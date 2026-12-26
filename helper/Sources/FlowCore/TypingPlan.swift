import Foundation

/// Chromium browsers sometimes drop a synthetic paste, so short single-line text is typed there instead.
/// Approach and limits adapted from OpenWhispr's macos-fast-paste.swift (MIT, see THIRD_PARTY.md).
public enum TypingPlan {
    static let maxLength = 2000
    static let maxChunk = 20

    static let chromiumBrowsers = [
        "com.google.Chrome", "org.chromium.Chromium", "com.brave.Browser", "com.microsoft.edgemac",
        "company.thebrowser.Browser", "company.thebrowser.dia", "com.vivaldi.Vivaldi",
        "com.operasoftware.Opera", "ai.perplexity.comet", "net.imput.helium",
    ]

    public static func isChromiumBrowser(_ bundleId: String) -> Bool {
        chromiumBrowsers.contains { bundleId == $0 || bundleId.hasPrefix($0 + ".") }
    }

    /// Nil when typing could do something a paste would not: a line break submits forms,
    /// and a lone character can trigger a page shortcut.
    public static func chunks(for text: String) -> [[UInt16]]? {
        guard text.count > 1, text.utf16.count <= maxLength,
              !text.contains(where: \.isNewline),
              !text.unicodeScalars.contains(where: { $0.properties.generalCategory == .control })
        else { return nil }
        var chunks: [[Character]] = []
        var length = 0
        for character in text {
            if chunks.isEmpty || length + character.utf16.count > maxChunk {
                chunks.append([])
                length = 0
            }
            chunks[chunks.count - 1].append(character)
            length += character.utf16.count
        }
        if chunks.count > 1, chunks[chunks.count - 1].count == 1, chunks[chunks.count - 2].count > 1 {
            chunks[chunks.count - 1].insert(chunks[chunks.count - 2].removeLast(), at: 0)
        }
        return chunks.map { Array(String($0).utf16) }
    }
}
