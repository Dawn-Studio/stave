import AppKit

/// `FlowHelper pasteboard-test` checks clipboard restore on a private pasteboard, never the user's own.
enum PasteboardTest {
    static func run() -> Never {
        let board = NSPasteboard(name: .init("own-flow.test.\(getpid())"))
        defer { board.releaseGlobally() }
        func expect(_ condition: Bool, _ name: String) {
            print(condition ? "ok   \(name)" : "FAIL \(name)")
            if !condition { exit(1) }
        }
        let original = NSPasteboardItem()
        original.setString("user text", forType: .string)
        original.setData(Data([1, 2, 3]), forType: .png)
        original.setString("<b>user text</b>", forType: .html)
        board.clearContents()
        board.writeObjects([original])

        let saved = PasteboardSnapshot(board)
        let promise = TranscriptPromise(pasteboard: board, transcript: "dictated")
        expect(promise.write(), "transcript offered")
        expect(!promise.waitForRead(timeout: 0.05), "an unread paste is noticed")
        expect(board.string(forType: .string) == "dictated", "app receives the transcript")
        expect(promise.waitForRead(timeout: 0.05), "the read is noticed")
        saved.restore()
        expect(board.string(forType: .string) == "user text", "text restored")
        expect(board.data(forType: .png) == Data([1, 2, 3]), "image restored")
        expect(board.string(forType: .html) == "<b>user text</b>", "rich text restored")

        let second = TranscriptPromise(pasteboard: board, transcript: "dictated")
        _ = second.write()
        board.clearContents()
        board.setString("newer copy", forType: .string)
        expect(!second.stillOwnsPasteboard, "a newer copy by the user is detected and kept")

        // Another process offers clipboard data and never delivers it, as an iOS Simulator can.
        let owner = Process()
        let output = Pipe()
        owner.executableURL = Bundle.main.executableURL
        owner.arguments = ["stuck-pasteboard-owner", board.name.rawValue]
        owner.standardOutput = output
        try! owner.run()
        _ = output.fileHandleForReading.availableData
        let start = Date()
        let stuck = PasteboardSnapshot.take(board, timeout: 0.4)
        let third = TranscriptPromise(pasteboard: board, transcript: "dictated")
        let offered = third.write()
        let elapsed = Date().timeIntervalSince(start)
        owner.terminate()
        expect(stuck == nil, "a clipboard that never answers is given up on")
        expect(offered && board.string(forType: .string) == "dictated", "the transcript still goes through")
        expect(elapsed < 1, "without a freeze (\(Int(elapsed * 1000)) ms)")
        exit(0)
    }

    /// Owns the named pasteboard and sleeps when asked for its data.
    static func runStuckOwner(_ name: String) -> Never {
        final class Provider: NSObject, NSPasteboardItemDataProvider {
            func pasteboard(_: NSPasteboard?, item _: NSPasteboardItem, provideDataForType _: NSPasteboard.PasteboardType) { sleep(30) }
        }
        let provider = Provider()
        let item = NSPasteboardItem()
        item.setDataProvider(provider, forTypes: [.string])
        let board = NSPasteboard(name: .init(name))
        board.clearContents()
        board.writeObjects([item])
        try? FileHandle.standardOutput.write(contentsOf: Data("ready\n".utf8))
        withExtendedLifetime(provider) { RunLoop.current.run(until: Date(timeIntervalSinceNow: 30)) }
        exit(0)
    }
}
