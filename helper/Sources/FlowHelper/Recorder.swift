import AudioToolbox
import FlowCore
import Foundation

/// Microphone to 16 kHz mono. Every buffer is written to disk before it is used for anything else.
final class Recorder {
    struct Recording { let samples: [Float]; let startDelayMs: Double?; let device: String }
    struct Failure: LocalizedError { let message: String; var errorDescription: String? { message } }

    /// Called on the recorder's queue, about 20 times a second.
    var onLevel: ((Float) -> Void)?
    /// The input device changed or stalled and recording continued on another one.
    var onDeviceChange: ((String) -> Void)?

    /// A meeting is too long to keep in memory, and has to stay in step with the other track.
    enum Purpose { case dictation, meeting }
    private let purpose: Purpose
    init(for purpose: Purpose = .dictation) { self.purpose = purpose }

    private let work = DispatchQueue(label: "own-flow.recorder", qos: .userInteractive)
    /// Must not be `work`: closing the microphone on `work` waits for the callbacks, so on one queue
    /// they would wait for each other until macOS gives up, about 29 seconds later.
    private let callbacks = DispatchQueue(label: "own-flow.recorder.callbacks", qos: .userInteractive)
    private var pendingStop: (id: Int, run: () -> Void)?
    private var stops = 0
    private var queue: AudioQueueRef?
    private var generation = 0
    private var writer: WavWriter?
    private var samples: [Float] = []
    private var written = 0
    private var startedAt: TimeInterval = 0
    private var firstBufferAt: TimeInterval?
    private var lastBufferAt: TimeInterval = 0
    private var levelTick = 0
    private var watchdog: DispatchSourceTimer?
    private var preferredUID: String?
    private var deviceName = ""

    func start(url: URL, preferredUID: String?) throws {
        try work.sync {
            // A quick second press must not be stopped by the tail of the recording before it.
            runPendingStop()
            teardownQueue()
            samples.removeAll(keepingCapacity: true)
            startedAt = ProcessInfo.processInfo.systemUptime
            written = 0
            firstBufferAt = nil
            levelTick = 0
            self.preferredUID = preferredUID
            writer = try WavWriter(url: url)
            do { try openQueue(preferredUID: preferredUID) } catch {
                try? writer?.close()
                writer = nil
                try? FileManager.default.removeItem(at: url)
                throw error
            }
            startWatchdog()
        }
    }

    /// Keeps listening for `tail` seconds after release so the last word is not cut off.
    func stop(tail: TimeInterval, completion: @escaping (Recording) -> Void) {
        work.async { [self] in
            stops += 1
            let id = stops
            pendingStop = (id, { [self] in
                watchdog?.cancel()
                watchdog = nil
                teardownQueue()
                do { try writer?.close() } catch { IPC.log("closing the recording failed: \(error)") }
                writer = nil
                completion(Recording(
                    samples: samples, startDelayMs: firstBufferAt.map { ($0 - startedAt) * 1000 }, device: deviceName))
            })
            work.asyncAfter(deadline: .now() + tail) { [self] in
                if pendingStop?.id == id { runPendingStop() }
            }
        }
    }

    private func runPendingStop() {
        let stop = pendingStop
        pendingStop = nil
        stop?.run()
    }

    /// A copy of the audio so far, from sample `start` on.
    func samples(from start: Int, completion: @escaping ([Float]) -> Void) {
        work.async { [self] in completion(start < samples.count ? Array(samples[start...]) : []) }
    }

    private func openQueue(preferredUID: String?) throws {
        guard let device = AudioDevices.resolve(preferredUID: preferredUID) else {
            throw Failure(message: "No microphone found")
        }
        var format = AudioStreamBasicDescription(
            mSampleRate: Double(WavWriter.sampleRate), mFormatID: kAudioFormatLinearPCM,
            mFormatFlags: kLinearPCMFormatFlagIsSignedInteger | kLinearPCMFormatFlagIsPacked,
            mBytesPerPacket: 2, mFramesPerPacket: 1, mBytesPerFrame: 2, mChannelsPerFrame: 1,
            mBitsPerChannel: 16, mReserved: 0)
        generation += 1
        let current = generation
        var newQueue: AudioQueueRef?
        try check(AudioQueueNewInputWithDispatchQueue(&newQueue, &format, 0, callbacks) { [weak self] aq, buffer, _, _, _ in
            let block = Array(UnsafeBufferPointer(
                start: buffer.pointee.mAudioData.assumingMemoryBound(to: Int16.self),
                count: Int(buffer.pointee.mAudioDataByteSize) / 2))
            AudioQueueEnqueueBuffer(aq, buffer, 0, nil)
            let arrivedAt = ProcessInfo.processInfo.systemUptime
            self?.work.async {
                guard let self, self.generation == current else { return }
                block.withUnsafeBufferPointer { self.consume($0, arrivedAt: arrivedAt) }
            }
        }, "open the microphone")
        guard let newQueue else { throw Failure(message: "Could not open the microphone") }
        do {
            var uid = device.uid as CFString
            try check(withUnsafePointer(to: &uid) {
                AudioQueueSetProperty(newQueue, kAudioQueueProperty_CurrentDevice, $0,
                                      UInt32(MemoryLayout<CFString>.size))
            }, "select \(device.name)")
            for _ in 0..<6 {
                var buffer: AudioQueueBufferRef?
                try check(AudioQueueAllocateBuffer(newQueue, 640, &buffer), "allocate audio buffers")  // 20 ms
                if let buffer { AudioQueueEnqueueBuffer(newQueue, buffer, 0, nil) }
            }
            try check(AudioQueueStart(newQueue, nil), "start \(device.name)")
        } catch {
            AudioQueueDispose(newQueue, true)
            throw error
        }
        queue = newQueue
        deviceName = device.name
        lastBufferAt = ProcessInfo.processInfo.systemUptime
    }

    private func teardownQueue() {
        generation += 1  // Late callbacks from the old queue are ignored.
        guard let queue else { return }
        AudioQueueStop(queue, true)
        AudioQueueDispose(queue, true)
        self.queue = nil
    }

    private func consume(_ block: UnsafeBufferPointer<Int16>, arrivedAt: TimeInterval) {
        let count = block.count
        guard count > 0 else { return }
        lastBufferAt = arrivedAt
        if firstBufferAt == nil { firstBufferAt = lastBufferAt }
        do {
            if purpose == .meeting {
                let gap = TrackClock.missingSamples(elapsed: lastBufferAt - startedAt, written: written, incoming: count)
                if gap > 0 { try writer?.appendSilence(gap); written += gap }
            }
            try writer?.append(block)
            written += count
        } catch { IPC.log("writing audio failed: \(error)") }
        if purpose == .dictation { samples.append(contentsOf: block.lazy.map { Float($0) / 32768 }) }
        levelTick += 1
        if levelTick % 2 == 0 { onLevel?(AudioLevel.rms(block)) }
    }

    /// Unplugging a device stops the buffers without an error. Move to another microphone and carry on.
    private func startWatchdog() {
        let timer = DispatchSource.makeTimerSource(queue: work)
        timer.schedule(deadline: .now() + 1, repeating: 0.5)
        timer.setEventHandler { [weak self] in
            guard let self, ProcessInfo.processInfo.systemUptime - self.lastBufferAt > 1.5 else { return }
            self.teardownQueue()
            do {
                try self.openQueue(preferredUID: self.preferredUID)
                self.onDeviceChange?(self.deviceName)
            } catch { IPC.log("microphone restart failed: \(error.localizedDescription)") }
            self.lastBufferAt = ProcessInfo.processInfo.systemUptime
        }
        timer.resume()
        watchdog = timer
    }

    private func check(_ status: OSStatus, _ what: String) throws {
        guard status == noErr else { throw Failure(message: "Could not \(what) (error \(status))") }
    }
}
