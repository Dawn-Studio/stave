import FlowCore

/// Feeds the open part of a recording to the speech model for `LivePreview`.
struct LiveReader {
    let transcriber: Transcriber
    private(set) var preview = LivePreview()

    init(transcriber: Transcriber) { self.transcriber = transcriber }

    /// `samples` starts at `preview.windowStart`. Returns true when there is something new to show.
    mutating func step(_ samples: [Float]) async -> Bool {
        guard samples.count > 6_400, AudioLevel.verdict(samples) == .speech else { return false }
        if Double(samples.count) > LivePreview.maximumWindow * 16_000 {
            let cut = Speech.quietestPoint(samples, in: samples.count / 2..<(samples.count - 24_000))
            guard let done = try? await transcriber.transcribe(Array(samples[..<cut])) else { return false }
            preview.freeze(done.text, upTo: preview.windowStart + cut)
            guard let rest = try? await transcriber.transcribe(Array(samples[cut...])) else { return true }
            preview.read(rest.text)
            return true
        }
        guard let read = try? await transcriber.transcribe(samples) else { return false }
        preview.read(read.text)
        return true
    }
}
