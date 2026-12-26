import Foundation

/// Finding speech and quiet spots in 16 kHz mono audio.
public enum Speech {
    static let frame = 480  // 30 ms

    static func levels(_ samples: ArraySlice<Float>) -> [Float] {
        stride(from: samples.startIndex, to: samples.endIndex, by: frame).map { start in
            let block = samples[start..<min(start + frame, samples.endIndex)]
            return (block.reduce(0) { $0 + $1 * $1 } / Float(block.count)).squareRoot()
        }
    }

    /// The middle of the quietest 90 ms in `range`: the best place to cut without splitting a word.
    public static func quietestPoint(_ samples: [Float], in range: Range<Int>) -> Int {
        let range = range.clamped(to: 0..<samples.count)
        let levels = levels(samples[range])
        guard levels.count > 3 else { return range.lowerBound + range.count / 2 }
        let best = (0..<(levels.count - 2)).min { a, b in
            levels[a] + levels[a + 1] + levels[a + 2] < levels[b] + levels[b + 1] + levels[b + 2]
        }!
        return range.lowerBound + best * frame + frame * 3 / 2
    }

    /// Stretches that hold speech, none longer than `maxSeconds`, with a little room around each.
    public static func chunks(_ samples: [Float], maxSeconds: Double = 25, joinGap: Double = 1.0) -> [Range<Int>] {
        let levels = levels(samples[...])
        guard !levels.isEmpty else { return [] }
        // Above the room noise, but never so high that quiet speakers disappear.
        let noise = levels.sorted()[levels.count / 10]
        let threshold = min(0.008, max(0.0015, noise * 3))
        let join = Int(joinGap * 16_000), pad = 4_000, maximum = Int(maxSeconds * 16_000)

        var regions: [Range<Int>] = []
        for (index, level) in levels.enumerated() where level > threshold {
            let start = index * frame, end = min(start + frame, samples.count)
            if let last = regions.last, start - last.upperBound < join {
                regions[regions.count - 1] = last.lowerBound..<end
            } else {
                regions.append(start..<end)
            }
        }
        return regions.filter { $0.count >= frame * 3 }.flatMap { region -> [Range<Int>] in
            var rest = max(0, region.lowerBound - pad)..<min(samples.count, region.upperBound + pad)
            var parts: [Range<Int>] = []
            while rest.count > maximum {
                let cut = quietestPoint(samples, in: (rest.lowerBound + maximum / 2)..<(rest.lowerBound + maximum))
                parts.append(rest.lowerBound..<cut)
                rest = cut..<rest.upperBound
            }
            return parts + [rest]
        }
    }
}

/// Keeps a track in step with the clock. Devices stop delivering audio when they are swapped or idle;
/// without silence in those gaps the two sides of a meeting would drift apart.
public enum TrackClock {
    public static func missingSamples(elapsed: TimeInterval, written: Int, incoming: Int, rate: Int = 16_000) -> Int {
        let missing = Int(elapsed * Double(rate)) - incoming - written
        return missing > rate * 3 / 10 ? missing : 0
    }
}
