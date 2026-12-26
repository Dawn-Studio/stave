import AVFoundation
import CoreAudio
import FlowCore

/// Everything this Mac plays, as 16 kHz mono on disk, through a Core Audio tap. Needs the
/// "System Audio Recording" permission; without it macOS delivers silence instead of an error.
final class SystemAudio {
    enum Permission: String { case granted, denied, unknown }

    var onLevel: ((Float) -> Void)?

    private let work = DispatchQueue(label: "own-flow.system-audio", qos: .userInitiated)
    private var tap = AudioObjectID(kAudioObjectUnknown)
    private var device = AudioObjectID(kAudioObjectUnknown)
    private var proc: AudioDeviceIOProcID?
    private var converter: AVAudioConverter?
    private var format: AVAudioFormat?
    private var writer: WavWriter?
    private var written = 0
    private var startedAt: TimeInterval = 0
    private var lastBufferAt: TimeInterval = 0
    private var levelTick = 0
    private var watchdog: DispatchSourceTimer?
    private var permissionAtStart = Permission.unknown

    private static let output = AVAudioFormat(
        commonFormat: .pcmFormatInt16, sampleRate: Double(WavWriter.sampleRate), channels: 1, interleaved: true)!

    /// Asks macOS for the current state without showing a prompt. There is no public call for this.
    static func permission() -> Permission {
        typealias Preflight = @convention(c) (CFString, CFDictionary?) -> Int
        guard let library = dlopen("/System/Library/PrivateFrameworks/TCC.framework/Versions/A/TCC", RTLD_NOW),
              let symbol = dlsym(library, "TCCAccessPreflight") else { return .unknown }
        switch unsafeBitCast(symbol, to: Preflight.self)("kTCCServiceAudioCapture" as CFString, nil) {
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

    func start(url: URL) throws {
        try work.sync {
            writer = try WavWriter(url: url)
            written = 0
            startedAt = ProcessInfo.processInfo.systemUptime
            do { try open() } catch {
                close()
                try? writer?.close()
                writer = nil
                try? FileManager.default.removeItem(at: url)
                throw error
            }
            startWatchdog()
        }
    }

    func stop(completion: @escaping () -> Void) {
        work.async { [self] in
            watchdog?.cancel()
            watchdog = nil
            close()
            do { try writer?.close() } catch { IPC.log("closing system audio failed: \(error)") }
            writer = nil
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
            throw Recorder.Failure(message: "The call's audio format is not supported")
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
        guard let format, let converter, writer != nil,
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
        append(UnsafeBufferPointer(start: data, count: Int(result.frameLength)))
    }

    private func append(_ block: UnsafeBufferPointer<Int16>) {
        do {
            let gap = TrackClock.missingSamples(elapsed: lastBufferAt - startedAt, written: written, incoming: block.count)
            if gap > 0 { try writer?.appendSilence(gap); written += gap }
            try writer?.append(block)
            written += block.count
        } catch { IPC.log("writing system audio failed: \(error)") }
        levelTick += 1
        if levelTick % 8 == 0 { onLevel?(AudioLevel.rms(block)) }
    }

    /// Opens the tap again after the output device changed, or once permission is given.
    private func startWatchdog() {
        let timer = DispatchSource.makeTimerSource(queue: work)
        timer.schedule(deadline: .now() + 2, repeating: 2)
        timer.setEventHandler { [weak self] in
            guard let self else { return }
            let stalled = ProcessInfo.processInfo.systemUptime - self.lastBufferAt > 4
            let allowed = self.permissionAtStart != .granted && Self.permission() == .granted
            guard stalled || allowed else { return }
            self.close()
            do { try self.open() } catch { IPC.log("system audio restart failed: \(error.localizedDescription)") }
            self.lastBufferAt = ProcessInfo.processInfo.systemUptime
        }
        timer.resume()
        watchdog = timer
    }

    private func check(_ status: OSStatus, _ what: String) throws {
        guard status == noErr else { throw Recorder.Failure(message: "Could not \(what) (error \(status))") }
    }
}
