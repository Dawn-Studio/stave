import AVFoundation
import CoreAudio
import FlowCore

/// Everything this Mac plays, as 16 kHz mono on disk, through a Core Audio tap. Needs the
/// "System Audio Recording" permission; without it macOS delivers silence instead of an error.
final class SystemAudio {
    enum Permission: String { case granted, denied, unknown }

    var onLevel: ((Float) -> Void)?
    /// The sound of the call is being lost. Called once each time that happens.
    var onFailure: ((String) -> Void)?

    private let work = DispatchQueue(label: "own-flow.system-audio", qos: .userInitiated)
    private var tap = AudioObjectID(kAudioObjectUnknown)
    private var device = AudioObjectID(kAudioObjectUnknown)
    private var proc: AudioDeviceIOProcID?
    private var converter: AVAudioConverter?
    private var format: AVAudioFormat?
    private var track: Track?
    private var lastBufferAt: TimeInterval = 0
    private var levelTick = 0
    private var watchdog: DispatchSourceTimer?
    private var permissionAtStart = Permission.unknown
    private var lost = false

    private static let output = AVAudioFormat(
        commonFormat: .pcmFormatInt16, sampleRate: Double(WavWriter.sampleRate), channels: 1, interleaved: true)!

    private typealias Preflight = @convention(c) (CFString, CFDictionary?) -> Int
    private static let preflight: Preflight? = {
        guard let library = dlopen("/System/Library/PrivateFrameworks/TCC.framework/Versions/A/TCC", RTLD_NOW),
              let symbol = dlsym(library, "TCCAccessPreflight") else { return nil }
        return unsafeBitCast(symbol, to: Preflight.self)
    }()

    /// Asks macOS for the current state without showing a prompt. There is no public call for this, so an update of
    /// macOS can take it away; the answer is then "unknown" and recording still works.
    static func permission() -> Permission {
        switch preflight?("kTCCServiceAudioCapture" as CFString, nil) {
        case 0: return .granted
        case 1: return .denied
        default: return .unknown
        }
    }

    /// Opening a tap is what makes macOS ask.
    static func requestPermission(completion: @escaping () -> Void) {
        let probe = SystemAudio()
        probe.work.async {
            try? probe.open()
            probe.work.asyncAfter(deadline: .now() + 1) { probe.close(); completion() }
        }
    }

    func start(url: URL, elapsed: TimeInterval) throws {
        try work.sync {
            track = try Track(url: url, elapsed: elapsed, now: ProcessInfo.processInfo.systemUptime)
            track?.onFailure = onFailure
            do { try open() } catch {
                close()
                try? track?.close()
                track = nil
                if elapsed == 0 { try? FileManager.default.removeItem(at: url) }
                throw error
            }
            lost = false
            startWatchdog()
        }
    }

    func stop(completion: @escaping () -> Void) {
        work.async { [self] in
            watchdog?.cancel()
            watchdog = nil
            close()
            do { try track?.close() } catch { IPC.log("closing system audio failed: \(error.localizedDescription)") }
            track = nil
            completion()
        }
    }

    private func open() throws {
        permissionAtStart = Self.permission()
        let description = CATapDescription(monoGlobalTapButExcludeProcesses: [])
        description.name = "Own Flow meeting"
        description.isPrivate = true
        description.muteBehavior = .unmuted
        try check(AudioHardwareCreateProcessTap(description, &tap), "listen to the call")

        var address = AudioObjectPropertyAddress(
            mSelector: kAudioTapPropertyFormat, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var stream = AudioStreamBasicDescription()
        var size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
        try check(AudioObjectGetPropertyData(tap, &address, 0, nil, &size, &stream), "read the call's audio format")
        guard let format = AVAudioFormat(streamDescription: &stream) else {
            throw Track.Failure("The call's audio format is not supported")
        }
        self.format = format
        converter = AVAudioConverter(from: format, to: Self.output)

        // Only the tap, no real device: some output devices also have inputs, which would be mixed in.
        let settings: [String: Any] = [
            kAudioAggregateDeviceNameKey: "Own Flow meeting",
            kAudioAggregateDeviceUIDKey: "own-flow.\(UUID().uuidString)",
            kAudioAggregateDeviceIsPrivateKey: true,
            kAudioAggregateDeviceTapAutoStartKey: true,
            kAudioAggregateDeviceTapListKey: [[
                kAudioSubTapUIDKey: description.uuid.uuidString, kAudioSubTapDriftCompensationKey: true,
            ]],
        ]
        try check(AudioHardwareCreateAggregateDevice(settings as CFDictionary, &device), "prepare the call recorder")
        try check(AudioDeviceCreateIOProcIDWithBlock(&proc, device, work) { [weak self] _, input, _, _, _ in
            self?.consume(input)
        }, "prepare the call recorder")
        try check(AudioDeviceStart(device, proc), "record the call")
        lastBufferAt = ProcessInfo.processInfo.systemUptime
    }

    private func close() {
        if device != kAudioObjectUnknown {
            if let proc {
                AudioDeviceStop(device, proc)
                AudioDeviceDestroyIOProcID(device, proc)
            }
            AudioHardwareDestroyAggregateDevice(device)
        }
        if tap != kAudioObjectUnknown { AudioHardwareDestroyProcessTap(tap) }
        proc = nil
        device = AudioObjectID(kAudioObjectUnknown)
        tap = AudioObjectID(kAudioObjectUnknown)
    }

    private func consume(_ input: UnsafePointer<AudioBufferList>) {
        guard let format, let converter, let track,
              let source = AVAudioPCMBuffer(pcmFormat: format, bufferListNoCopy: input), source.frameLength > 0 else { return }
        lastBufferAt = ProcessInfo.processInfo.systemUptime
        let capacity = AVAudioFrameCount(Double(source.frameLength) * 16_000 / format.sampleRate) + 32
        guard let result = AVAudioPCMBuffer(pcmFormat: Self.output, frameCapacity: capacity) else { return }
        var used = false
        converter.convert(to: result, error: nil) { _, status in
            status.pointee = used ? .noDataNow : .haveData
            used = true
            return source
        }
        guard result.frameLength > 0, let data = result.int16ChannelData?[0] else { return }
        let block = UnsafeBufferPointer(start: data, count: Int(result.frameLength))
        track.append(block, at: lastBufferAt)
        levelTick += 1
        if levelTick % 8 == 0 { onLevel?(AudioLevel.rms(block)) }
    }

    /// Opens the tap again when it went quiet while the Mac plays something, for example after the output device
    /// changed, or once permission is given. A Mac that plays nothing delivers nothing, and that is fine.
    private func startWatchdog() {
        let timer = DispatchSource.makeTimerSource(queue: work)
        timer.schedule(deadline: .now() + 2, repeating: 2)
        timer.setEventHandler { [weak self] in
            guard let self else { return }
            let stalled = ProcessInfo.processInfo.systemUptime - self.lastBufferAt > 4 && (self.lost || AudioDevices.isPlaying)
            let allowed = self.permissionAtStart != .granted && Self.permission() == .granted
            guard stalled || allowed else { return }
            self.close()
            do {
                try self.open()
                self.lost = false
                IPC.log("system audio opened again")
            } catch {
                IPC.log("system audio restart failed: \(error.localizedDescription)")
                if !self.lost { self.onFailure?("The sound of this Mac stopped. \(error.localizedDescription)") }
                self.lost = true
            }
            self.lastBufferAt = ProcessInfo.processInfo.systemUptime
        }
        timer.resume()
        watchdog = timer
    }
}
