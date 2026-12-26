import Foundation

/// Joins the two tracks of a meeting into one conversation. The microphone is me; the call is everyone else.
public enum MeetingTranscript {
    public struct Word: Equatable {
        public let text: String, start: Double, end: Double
        public init(_ text: String, _ start: Double, _ end: Double) { self.text = text; self.start = start; self.end = end }
    }
    /// A stretch where one voice on the call was heard.
    public struct Turn: Equatable {
        public let speaker: Int, start: Double, end: Double
        public init(speaker: Int, start: Double, end: Double) { self.speaker = speaker; self.start = start; self.end = end }
    }
    public struct Line: Codable, Equatable {
        /// "me", or "1", "2"... in the order they first speak.
        public var speaker: String
        public var start: Double, end: Double
        public var text: String
    }

    public static func build(mine: [Word], theirs: [Word], turns: [Turn]) -> [Line] {
        let mePhrases = phrases(mine).filter { !isEcho($0, of: theirs) }
        var names: [Int: String] = [:]
        let theirLines = phrases(theirs).map { phrase -> Line in
            let speaker = speaker(of: phrase, in: turns)
            if names[speaker] == nil { names[speaker] = String(names.count + 1) }
            return line(names[speaker]!, phrase)
        }
        let all = (mePhrases.map { line("me", $0) } + theirLines).sorted { $0.start < $1.start }
        return all.reduce(into: [Line]()) { lines, next in
            // One paragraph per speaker until someone else talks, a pause, or it gets long.
            if let last = lines.last, last.speaker == next.speaker, next.start - last.end < 2.5, last.text.count < 500 {
                lines[lines.count - 1].text += " " + next.text
                lines[lines.count - 1].end = max(last.end, next.end)
            } else {
                lines.append(next)
            }
        }
    }

    private static func line(_ speaker: String, _ words: [Word]) -> Line {
        Line(speaker: speaker, start: words[0].start, end: words[words.count - 1].end, text: words.map(\.text).joined(separator: " "))
    }

    /// Splits at sentence ends and pauses, so an interruption lands in the right place.
    static func phrases(_ words: [Word]) -> [[Word]] {
        words.reduce(into: [[Word]]()) { result, word in
            if let last = result.last?.last, word.start - last.end < 0.7, !(last.text.last.map { ".!?".contains($0) } ?? false) {
                result[result.count - 1].append(word)
            } else {
                result.append([word])
            }
        }
    }

    static func speaker(of phrase: [Word], in turns: [Turn]) -> Int {
        guard !turns.isEmpty else { return 0 }
        var overlap: [Int: Double] = [:]
        for word in phrase {
            for turn in turns where turn.start < word.end && turn.end > word.start {
                overlap[turn.speaker, default: 0] += min(turn.end, word.end) - max(turn.start, word.start)
            }
        }
        if let best = overlap.max(by: { ($0.value, -$0.key) < ($1.value, -$1.key) }) { return best.key }
        let middle = (phrase[0].start + phrase[phrase.count - 1].end) / 2
        return turns.min { distance($0, middle) < distance($1, middle) }!.speaker
    }

    private static func distance(_ turn: Turn, _ time: Double) -> Double { max(turn.start - time, time - turn.end, 0) }

    /// Without headphones the microphone also hears the call. Those words are already on the other track.
    static func isEcho(_ phrase: [Word], of theirs: [Word]) -> Bool {
        let short = phrase.count < 4
        let reach = short ? 0.6 : 1.5
        let from = phrase[0].start - reach, to = phrase[phrase.count - 1].end + reach
        var nearby: [String: Int] = [:]
        for word in theirs where word.end > from && word.start < to { nearby[key(word.text), default: 0] += 1 }
        let matches = phrase.filter { word in
            guard let count = nearby[key(word.text)], count > 0 else { return false }
            nearby[key(word.text)] = count - 1
            return true
        }.count
        return Double(matches) >= Double(phrase.count) * (short ? 1 : 0.7)
    }

    private static func key(_ word: String) -> String { word.lowercased().filter { $0.isLetter || $0.isNumber } }
}
