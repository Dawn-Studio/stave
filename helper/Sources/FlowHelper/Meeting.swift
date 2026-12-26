import AVFoundation
import FlowCore
import FluidAudio

/// Records both sides of a meeting to `mic.wav` and `system.wav` in the meeting's folder.
final class MeetingRecorder {
    private let microphone = Recorder()
    private let system = SystemAudio()
    private var levels: (mic: Float, system: Float) = (0, 0)
    private let lock = NSLock()
    private var timer: Timer?
    private(set) var id: String?

    /// Returns a warning when only the microphone could be recorded. With `elapsed` over 0 it goes on with a meeting
    /// that was cut off.
    func start(id: String, folder: URL, microphoneUID: String?, elapsed: TimeInterval) throws -> String? {
        microphone.onLevel = { [weak self] value in self?.raise { $0.mic = max($0.mic, value) } }
        system.onLevel = { [weak self] value in self?.raise { $0.system = max($0.system, value) } }
        microphone.onFailure = { IPC.send(.meeting(id: id, .problem("\($0). Your voice is not being recorded"))) }
        system.onFailure = { IPC.send(.meeting(id: id, .problem("\($0). The others are not being recorded"))) }
        try microphone.start(url: folder.appendingPathComponent("mic.wav"), preferredUID: microphoneUID, elapsed: elapsed)
        self.id = id
        timer = .scheduledTimer(withTimeInterval: 0.2, repeats: true) { [weak self] _ in
            guard let self else { return }
            self.lock.lock()
            let now = self.levels
            self.levels = (0, 0)
            self.lock.unlock()
            IPC.send(.meetingLevel(mic: now.mic, system: now.system))
        }
        do {
            try system.start(url: folder.appendingPathComponent("system.wav"), elapsed: elapsed)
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
/// Works through the tracks in parts, so the length of a meeting does not decide how much memory it takes.
enum MeetingProcessor {
    struct Result { let lines: Int; let seconds: Double; let warning: String? }

    static func run(folder: URL, transcriber: Transcriber, speakerModel: URL?,
                    progress: @escaping (Double) -> Void) async throws -> Result {
        let audio = folder.appendingPathComponent("audio.m4a")
        let recorded = ["mic.wav", "system.wav"].map(folder.appendingPathComponent)
        let files = FileManager.default
        let fresh = files.fileExists(atPath: recorded[0].path)
        var sources = recorded
        if !fresh {
            sources = ["mic.part.wav", "system.part.wav"].map(folder.appendingPathComponent)
            try split(audio, into: sources)
        }
        defer { if !fresh { sources.forEach { try? files.removeItem(at: $0) } } }
        let tracks = try sources.map { files.fileExists(atPath: $0.path) ? try WavReader(url: $0) : nil }
        let seconds = Double(tracks.compactMap { $0?.count }.max() ?? 0) / 16_000

        let chunks = tracks.map { track in track.map { Speech.chunks(count: $0.count, read: $0.samples) } ?? [] }
        let total = max(1, chunks.joined().reduce(0) { $0 + $1.count })
        var done = 0
        var words: [[MeetingTranscript.Word]] = [[], []]
        for (track, ranges) in chunks.enumerated() {
            for range in ranges {
                // One chunk at a time, so a dictation in between waits a fraction of a second at most.
                words[track] += try await transcriber.words(tracks[track]!.samples(range), offset: Double(range.lowerBound) / 16_000)
                done += range.count
                progress(0.8 * Double(done) / Double(total))
            }
        }

        var turns: [MeetingTranscript.Turn] = []
        var warnings: [String] = []
        // The microphone always delivers something. The other track stays empty when the Mac played nothing.
        if fresh, seconds > 0, tracks[0]?.count == 0 { warnings.append("Your microphone delivered no sound") }
        if fresh, seconds > 0, tracks[1]?.count == 0 { warnings.append("Nothing was heard from the others") }
        if let speakerModel, let others = tracks[1], !words[1].isEmpty {
            do { turns = try await self.turns(others, model: speakerModel) } catch {
                warnings.append("The other speakers could not be told apart. \(error.localizedDescription)")
            }
        }
        progress(0.95)

        let lines = MeetingTranscript.build(mine: words[0], theirs: words[1], turns: turns)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        let transcript = folder.appendingPathComponent("transcript.json")
        try encoder.encode(lines).write(to: transcript, options: .atomic)
        try files.setAttributes([.posixPermissions: 0o600], ofItemAtPath: transcript.path)

        if fresh, seconds > 0 {
            // The WAV files go only once the small copy is complete and readable.
            let partial = folder.appendingPathComponent("audio.partial.m4a")
            try writeStereo(tracks, to: partial)
            let check = try AVAudioFile(forReading: partial)
            guard abs(Double(check.length) / check.fileFormat.sampleRate - seconds) < 1 else { throw CocoaError(.fileWriteUnknown) }
            try? files.removeItem(at: audio)
            try files.moveItem(at: partial, to: audio)
            try files.setAttributes([.posixPermissions: 0o600], ofItemAtPath: audio.path)
            for url in recorded where files.fileExists(atPath: url.path) { try files.removeItem(at: url) }
        }
        progress(1)
        return Result(lines: lines.count, seconds: seconds, warning: warnings.isEmpty ? nil : warnings.joined(separator: ". "))
    }

    private static func turns(_ track: WavReader, model: URL) async throws -> [MeetingTranscript.Turn] {
        let config = Nemotron3Config.fast128
        let diarizer = Nemotron3Diarizer(config: config, models: try await Nemotron3Models.load(config: config, directory: model))
        var probabilities: [Float] = [], frames = 0
        func collect(_ results: [Nemotron3ChunkResult]) {
            for result in results { probabilities += result.probabilities; frames += result.frameCount }
        }
        for start in stride(from: 0, to: track.count, by: part) {
            diarizer.appendAudio(track.samples(start..<(start + part)))
            collect(try diarizer.processBufferedAudio())
        }
        collect(try diarizer.finishStream())
        return Nemotron3Diarizer.segments(probabilities: probabilities, frameCount: frames).map {
            .init(speaker: $0.speakerIndex, start: Double($0.startSeconds), end: Double($0.endSeconds))
        }
    }

    /// Ten seconds.
    private static let part = 160_000

    private static func writeStereo(_ tracks: [WavReader?], to url: URL) throws {
        let file = try AVAudioFile(forWriting: url, settings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 16_000, AVNumberOfChannelsKey: 2, AVEncoderBitRateKey: 48_000,
        ])
        let length = tracks.compactMap { $0?.count }.max() ?? 0
        for start in stride(from: 0, to: length, by: part) {
            let count = min(part, length - start)
            let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(count))!
            buffer.frameLength = AVAudioFrameCount(count)
            for (channel, track) in tracks.enumerated() {
                let samples = track?.samples(start..<(start + count)) ?? []
                // The shorter track ends in silence.
                for index in 0..<count { buffer.floatChannelData![channel][index] = index < samples.count ? samples[index] : 0 }
            }
            try file.write(from: buffer)
        }
    }

    /// Back to one file for each side.
    private static func split(_ url: URL, into parts: [URL]) throws {
        let file = try AVAudioFile(forReading: url)
        guard file.processingFormat.channelCount == 2 else { throw CocoaError(.fileReadCorruptFile) }
        let writers = try parts.map { try WavWriter(url: $0) }
        let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(part))!
        while file.framePosition < file.length {
            try file.read(into: buffer)
            if buffer.frameLength == 0 { break }
            for (channel, writer) in writers.enumerated() {
                let samples = UnsafeBufferPointer(start: buffer.floatChannelData![channel], count: Int(buffer.frameLength))
                    .map { Int16(max(-32768, min(32767, $0 * 32768))) }
                try samples.withUnsafeBufferPointer { try writer.append($0) }
            }
        }
        for writer in writers { try writer.close() }
    }
}
