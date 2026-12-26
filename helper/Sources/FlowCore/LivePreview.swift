import Foundation

/// Words shown while speaking. The open part of the recording is read again a few times a second;
/// a word counts as settled once two reads in a row agree on it. Only for display: the inserted text
/// always comes from one last read of the whole recording.
public struct LivePreview {
    /// First sample of the part that is still being read.
    public private(set) var windowStart = 0
    private var frozen: [Substring] = []
    private var latest: [Substring] = []
    private var settled = 0

    /// Seconds after which the open part is cut at a quiet spot, so every read stays short.
    public static let maximumWindow = 12.0

    public init() {}

    public var text: String { (frozen + latest).joined(separator: " ") }
    /// How many words at the end may still change.
    public var tentativeWords: Int { latest.count - settled }

    public mutating func read(_ text: String) {
        let words = text.split(whereSeparator: \.isWhitespace)
        settled = zip(words, latest).prefix { key($0) == key($1) }.count
        // Right after a cut there is nothing to compare with, but these words were on screen already.
        if latest.isEmpty, !frozen.isEmpty { settled = max(0, words.count - 2) }
        latest = words
    }

    /// The part before `sample` is final and `text` is what it says.
    public mutating func freeze(_ text: String, upTo sample: Int) {
        frozen += text.split(whereSeparator: \.isWhitespace)
        latest = []
        settled = 0
        windowStart = sample
    }
}

/// A word without capitals and punctuation, for comparing.
func key(_ word: some StringProtocol) -> String { word.lowercased().filter { $0.isLetter || $0.isNumber } }
