import AVFoundation
import FlowCore
import FluidAudio

/// Records both sides of a meeting to `mic.wav` and `system.wav` in the meeting's folder.
final class MeetingRecorder {
    private let microphone = Recorder(for: .meeting)
    private let system = SystemAudio()
    private var levels: (mic: Float, system: Float) = (0, 0)
    private let lock = NSLock()
    private var timer: Timer?
    private(set) var id: String?

    /// Returns a warning when only the microphone could be recorded.
    func start(id: String, folder: URL, microphoneUID: String?) throws -> String? {
        microphone.onLevel = { [weak self] value in self?.raise { $0.mic = max($0.mic, value) } }
        system.onLevel = { [weak self] value in self?.raise { $0.system = max($0.system, value) } }
        try microphone.start(url: folder.appendingPathComponent("mic.wav"), preferredUID: microphoneUID)
        self.id = id
        timer = .scheduledTimer(withTimeInterval: 0.2, repeats: true) { [weak self] _ in
            guard let self else { return }
            self.lock.lock()
            let now = self.levels
            self.levels = (0, 0)
            self.lock.unlock()
            IPC.send("meetingLevel", ["mic": now.mic, "system": now.system])
        }
        do {
            try system.start(url: folder.appendingPathComponent("system.wav"))
            return nil
        } catch {
            return "Only your microphone is recorded. \(error.localizedDescription)"
        }
    }

    func stop(completion: @escaping () -> Void) {
        guard id != nil else { return completion() }
        id = nil
        timer?.invalidate()
        timer = nil
        microphone.stop(tail: 0) { [system] _ in system.stop { DispatchQueue.main.async(execute: completion) } }
    }

    private func raise(_ change: (inout (mic: Float, system: Float)) -> Void) {
        lock.lock()
        change(&levels)
        lock.unlock()
    }
}

/// Turns the two tracks into `transcript.json` and one small `audio.m4a` (left: me, right: the call).
enum MeetingProcessor {
    struct Result { let lines: Int; let speakers: Int; let seconds: Double; let warning: String? }

    static func run(folder: URL, transcriber: Transcriber, speakerModel: URL?,
                    progress: @escaping (Double) -> Void) async throws -> Result {
        let audio = folder.appendingPathComponent("audio.m4a")
        let mic = folder.appendingPathComponent("mic.wav"), system = folder.appendingPathComponent("system.wav")
        let files = FileManager.default
        var tracks: [[Float]]
        let fresh = files.fileExists(atPath: mic.path)
        if fresh {
            tracks = [try WavWriter.readSamples(url: mic),
                      files.fileExists(atPath: system.path) ? try WavWriter.readSamples(url: system) : []]
        } else {
            tracks = try readStereo(audio)
        }
        let seconds = Double(tracks.map(\.count).max() ?? 0) / 16_000

        let chunks = tracks.map { Speech.chunks($0) }
        let total = max(1, chunks.reduce(0) { $0 + $1.reduce(0) { $0 + $1.count } })
        var done = 0
        var words: [[MeetingTranscript.Word]] = [[], []]
        for track in 0..<2 {
            for chunk in chunks[track] {
                // One chunk at a time, so a dictation in between waits a fraction of a second at most.
                words[track] += try await transcriber.words(Array(tracks[track][chunk]), offset: Double(chunk.lowerBound) / 16_000)
                done += chunk.count
                progress(0.8 * Double(done) / Double(total))
            }
        }

        var turns: [MeetingTranscript.Turn] = []
        var warning: String?
        if let speakerModel, !words[1].isEmpty {
            do { turns = try await self.turns(tracks[1], model: speakerModel) } catch {
                warning = "The other speakers could not be told apart. \(error.localizedDescription)"
            }
        }
        progress(0.95)

        let lines = MeetingTranscript.build(mine: words[0], theirs: words[1], turns: turns)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        let transcript = folder.appendingPathComponent("transcript.json")
        try encoder.encode(lines).write(to: transcript, options: .atomic)
        try files.setAttributes([.posixPermissions: 0o600], ofItemAtPath: transcript.path)

        if fresh {
            // The WAV files go only once the small copy is complete and readable.
            let partial = folder.appendingPathComponent("audio.partial.m4a")
            try writeStereo(tracks, to: partial)
            let check = try AVAudioFile(forReading: partial)
            guard abs(Double(check.length) / check.fileFormat.sampleRate - seconds) < 1 else { throw CocoaError(.fileWriteUnknown) }
            try? files.removeItem(at: audio)
            try files.moveItem(at: partial, to: audio)
            try files.setAttributes([.posixPermissions: 0o600], ofItemAtPath: audio.path)
            try files.removeItem(at: mic)
            if files.fileExists(atPath: system.path) { try files.removeItem(at: system) }
        }
        progress(1)
        return Result(lines: lines.count, speakers: Set(lines.map(\.speaker)).count, seconds: seconds, warning: warning)
    }

    private static func turns(_ samples: [Float], model: URL) async throws -> [MeetingTranscript.Turn] {
        let config = Nemotron3Config.fast128
        let diarizer = Nemotron3Diarizer(config: config, models: try await Nemotron3Models.load(config: config, directory: model))
        let (probabilities, frames) = try diarizer.processComplete(samples)
        return Nemotron3Diarizer.segments(probabilities: probabilities, frameCount: frames).map {
            .init(speaker: $0.speakerIndex, start: Double($0.startSeconds), end: Double($0.endSeconds))
        }
    }

    private static func writeStereo(_ tracks: [[Float]], to url: URL) throws {
        let file = try AVAudioFile(forWriting: url, settings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 16_000, AVNumberOfChannelsKey: 2, AVEncoderBitRateKey: 48_000,
        ])
        let length = tracks.map(\.count).max() ?? 0
        let size = 160_000
        for start in stride(from: 0, to: length, by: size) {
            let count = min(size, length - start)
            let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(count))!
            buffer.frameLength = AVAudioFrameCount(count)
            for channel in 0..<2 {
                let target = buffer.floatChannelData![channel]
                for index in 0..<count {
                    let position = start + index
                    target[index] = position < tracks[channel].count ? tracks[channel][position] : 0
                }
            }
            try file.write(from: buffer)
        }
    }

    private static func readStereo(_ url: URL) throws -> [[Float]] {
        let file = try AVAudioFile(forReading: url)
        guard file.processingFormat.channelCount == 2 else { throw CocoaError(.fileReadCorruptFile) }
        var tracks: [[Float]] = [[], []]
        let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: 160_000)!
        while file.framePosition < file.length {
            try file.read(into: buffer)
            if buffer.frameLength == 0 { break }
            for channel in 0..<2 {
                tracks[channel] += UnsafeBufferPointer(start: buffer.floatChannelData![channel], count: Int(buffer.frameLength))
            }
        }
        return tracks
    }
}
