import AudioToolbox
import FlowCore
import Foundation

/// Microphone to 16 kHz mono. Every buffer is written to disk before it is used for anything else.
final class Recorder {
    struct Recording {
        let samples: [Float], startDelayMs: Double?, device: String
        var seconds: Double { Double(samples.count) / Double(WavWriter.sampleRate) }
    }

    /// Called on the recorder's queue, about 20 times a second.
    var onLevel: ((Float) -> Void)?
    /// The input device changed or stalled and recording continued on another one.
    var onDeviceChange: ((String) -> Void)?
    /// Sound is being lost. Called once per recording for the disk and once for the microphone.
    var onFailure: ((String) -> Void)?

    private let work = DispatchQueue(label: "own-flow.recorder", qos: .userInteractive)
    /// Must not be `work`: closing the microphone on `work` waits for the callbacks, so on one queue
    /// they would wait for each other until macOS gives up, about 29 seconds later.
    private let callbacks = DispatchQueue(label: "own-flow.recorder.callbacks", qos: .userInteractive)
    private var pendingStop: (id: Int, run: () -> Void)?
    private var stops = 0
    private var queue: AudioQueueRef?
    private var generation = 0
    private var track: Track?
    /// Only for a dictation: a meeting is too long to keep in memory.
    private var samples: [Float]?
    private var microphoneLost = false
    private var startedAt: TimeInterval = 0
    private var firstBufferAt: TimeInterval?
    private var lastBufferAt: TimeInterval = 0
    private var levelTick = 0
    private var watchdog: DispatchSourceTimer?
    private var preferredUID: String?
    private var deviceName = ""

    /// For a meeting, `elapsed` is the time since it began: see `Track`.
    func start(url: URL, preferredUID: String?, elapsed: TimeInterval? = nil) throws {
        try work.sync {
            // A quick second press must not be stopped by the tail of the recording before it.
            runPendingStop()
            teardownQueue()
            samples = elapsed == nil ? [] : nil
            startedAt = ProcessInfo.processInfo.systemUptime
            firstBufferAt = nil
            microphoneLost = false
            levelTick = 0
            self.preferredUID = preferredUID
            track = try Track(url: url, elapsed: elapsed, now: startedAt)
            track?.onFailure = onFailure
            do { try openQueue(preferredUID: preferredUID) } catch {
                try? track?.close()
                track = nil
                if (elapsed ?? 0) == 0 { try? FileManager.default.removeItem(at: url) }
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
                do { try track?.close() } catch { IPC.log("closing the recording failed: \(error.localizedDescription)") }
                track = nil
                let recording = Recording(
                    samples: samples ?? [], startDelayMs: firstBufferAt.map { ($0 - startedAt) * 1000 }, device: deviceName)
                samples = nil
                completion(recording)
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
        work.async { [self] in completion(samples.map { Array($0.dropFirst(start)) } ?? []) }
    }

    private func openQueue(preferredUID: String?) throws {
        guard let device = AudioDevices.resolve(preferredUID: preferredUID) else {
            throw Track.Failure("No microphone found")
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
        guard let newQueue else { throw Track.Failure("Could not open the microphone") }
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
        guard !block.isEmpty else { return }
        lastBufferAt = arrivedAt
        if firstBufferAt == nil { firstBufferAt = lastBufferAt }
        track?.append(block, at: arrivedAt)
        samples?.append(contentsOf: block.lazy.map { Float($0) / 32768 })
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
            } catch {
                IPC.log("microphone restart failed: \(error.localizedDescription)")
                if !self.microphoneLost { self.onFailure?("The microphone stopped. \(error.localizedDescription)") }
                self.microphoneLost = true
            }
            self.lastBufferAt = ProcessInfo.processInfo.systemUptime
        }
        timer.resume()
        watchdog = timer
    }
}
