import Foundation

public enum AudioLevel {
    public static func rms(_ samples: UnsafeBufferPointer<Int16>) -> Float {
        guard !samples.isEmpty else { return 0 }
        var sum: Float = 0
        for sample in samples { let value = Float(sample) / 32768; sum += value * value }
        return (sum / Float(samples.count)).squareRoot()
    }

    public enum Verdict: String { case speech, quiet, digitalSilence }

    /// Speech models invent words for silent audio, so near-silent clips never reach them.
    /// All-zero audio means macOS is withholding the microphone.
    public static func verdict(_ samples: [Float], quietThreshold: Float = 0.0012) -> Verdict {
        guard samples.contains(where: { $0 != 0 }) else { return .digitalSilence }
        let window = 800  // 50 ms
        var loudWindows = 0
        var index = 0
        while index < samples.count {
            let end = min(index + window, samples.count)
            var sum: Float = 0
            for i in index..<end { sum += samples[i] * samples[i] }
            if (sum / Float(end - index)).squareRoot() > quietThreshold { loudWindows += 1 }
            index = end
        }
        return loudWindows >= 3 ? .speech : .quiet
    }

    /// Up to this many samples (2 s), a recording without words is a slip of the finger, not a problem to report.
    public static let shortRecording = 32_000

    /// Too short to hold a word (under 0.4 s), or short with nothing to hear.
    public static func isAccident(_ samples: [Float]) -> Bool {
        samples.count < 6_400 || (samples.count < shortRecording && verdict(samples) != .speech)
    }
}
