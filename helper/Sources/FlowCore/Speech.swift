import Foundation

/// Finding speech and quiet spots in 16 kHz mono audio.
public enum Speech {
    static let frame = 480  // 30 ms

    static func levels(_ samples: [Float]) -> [Float] {
        stride(from: 0, to: samples.count, by: frame).map { start in
            let block = samples[start..<min(start + frame, samples.count)]
            return (block.reduce(0) { $0 + $1 * $1 } / Float(block.count)).squareRoot()
        }
    }

    /// The middle of the quietest 90 ms in `range`: the best place to cut without splitting a word.
    public static func quietestPoint(_ samples: [Float], in range: Range<Int>) -> Int {
        let range = range.clamped(to: 0..<samples.count)
        return quietestPoint(Array(samples[range]), from: range.lowerBound)
    }

    private static func quietestPoint(_ samples: [Float], from start: Int) -> Int {
        let levels = levels(samples)
        guard levels.count > 3 else { return start + samples.count / 2 }
        let best = (0..<(levels.count - 2)).min { a, b in
            levels[a] + levels[a + 1] + levels[a + 2] < levels[b] + levels[b + 1] + levels[b + 2]
        }!
        return start + best * frame + frame * 3 / 2
    }

    /// Stretches that hold speech, none longer than `maxSeconds`, with a little room around each.
    /// `read` gets one part at a time, so a long meeting does not have to be in memory.
    public static func chunks(count: Int, maxSeconds: Double = 25, joinGap: Double = 1.0, read: (Range<Int>) -> [Float]) -> [Range<Int>] {
        let levels = stride(from: 0, to: count, by: frame * 2_000).flatMap { start in Self.levels(read(start..<min(start + frame * 2_000, count))) }
        guard !levels.isEmpty else { return [] }
        // Above the room noise, but never so high that quiet speakers disappear.
        let noise = levels.sorted()[levels.count / 10]
        let threshold = min(0.008, max(0.0015, noise * 3))
        let join = Int(joinGap * 16_000), pad = 4_000, maximum = Int(maxSeconds * 16_000)

        var regions: [Range<Int>] = []
        for (index, level) in levels.enumerated() where level > threshold {
            let start = index * frame, end = min(start + frame, count)
            if let last = regions.last, start - last.upperBound < join {
                regions[regions.count - 1] = last.lowerBound..<end
            } else {
                regions.append(start..<end)
            }
        }
        return regions.filter { $0.count >= frame * 3 }.flatMap { region -> [Range<Int>] in
            var rest = max(0, region.lowerBound - pad)..<min(count, region.upperBound + pad)
            var parts: [Range<Int>] = []
            while rest.count > maximum {
                let start = rest.lowerBound + maximum / 2
                let cut = quietestPoint(read(start..<(rest.lowerBound + maximum)), from: start)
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
