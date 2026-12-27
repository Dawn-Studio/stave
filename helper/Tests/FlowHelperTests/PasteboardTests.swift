import AppKit
import XCTest
@testable import FlowHelper

/// On a private pasteboard, never the user's own.
final class PasteboardTests: XCTestCase {
    private var board: NSPasteboard!

    override func setUp() { board = NSPasteboard(name: .init("stave.test.\(UUID().uuidString)")); board.clearContents() }
    override func tearDown() { board.releaseGlobally() }

    func testEverythingOnTheClipboardComesBackAfterADictation() {
        let original = NSPasteboardItem()
        original.setString("user text", forType: .string)
        original.setData(Data([1, 2, 3]), forType: .png)
        original.setString("<b>user text</b>", forType: .html)
        let second = NSPasteboardItem()
        second.setString("file:///tmp/a", forType: .fileURL)
        board.writeObjects([original, second])

        let saved = PasteboardSnapshot(board)
        let promise = TranscriptPromise(pasteboard: board, transcript: "dictated")
        XCTAssertTrue(promise.write())
        XCTAssertFalse(promise.waitForRead(timeout: 0.05), "nothing has read it yet")
        XCTAssertEqual(board.string(forType: .string), "dictated")
        XCTAssertTrue(promise.waitForRead(timeout: 0.05))
        saved.restore()

        let items = board.pasteboardItems ?? []
        XCTAssertEqual(items.count, 2)
        XCTAssertEqual(items.first?.string(forType: .string), "user text")
        XCTAssertEqual(items.first?.data(forType: .png), Data([1, 2, 3]))
        XCTAssertEqual(items.first?.string(forType: .html), "<b>user text</b>")
        XCTAssertEqual(items.last?.string(forType: .fileURL), "file:///tmp/a")
    }

    func testSomethingCopiedInTheMeantimeStays() {
        let promise = TranscriptPromise(pasteboard: board, transcript: "dictated")
        XCTAssertTrue(promise.write())
        board.clearContents()
        board.setString("newer copy", forType: .string)
        XCTAssertFalse(promise.stillOwnsPasteboard)
        XCTAssertFalse(promise.waitForRead(timeout: 1))
        XCTAssertFalse(promise.leaveText())
        XCTAssertEqual(board.string(forType: .string), "newer copy")
    }

    func testTextThatNoAppReadStaysOnTheClipboard() {
        let promise = TranscriptPromise(pasteboard: board, transcript: "dictated")
        XCTAssertTrue(promise.write())
        XCTAssertFalse(promise.waitForRead(timeout: 0.02))
        XCTAssertTrue(promise.leaveText())
        XCTAssertEqual(board.string(forType: .string), "dictated")
    }

    /// Otherwise clipboard managers would collect everything that is dictated.
    func testDictatedTextIsMarkedForClipboardManagers() {
        Inserter.copy("dictated", to: board)
        XCTAssertEqual(board.string(forType: .string), "dictated")
        XCTAssertTrue(board.types?.contains(.transient) == true)
        _ = TranscriptPromise(pasteboard: board, transcript: "again").write()
        XCTAssertTrue(board.types?.contains(.transient) == true)
    }

    /// Another process offers data and never delivers it, as an iOS Simulator can.
    func testAClipboardThatNeverAnswersDoesNotFreezeADictation() throws {
        let script = """
            ObjC.import('AppKit')
            ObjC.registerSubclass({ name: 'StuckOwner', protocols: ['NSPasteboardItemDataProvider'], methods: {
              'pasteboard:item:provideDataForType:': { types: ['void', ['id', 'id', 'id']], implementation: () => $.NSThread.sleepForTimeInterval(20) } } })
            const owner = $.StuckOwner.alloc.init, item = $.NSPasteboardItem.alloc.init
            item.setDataProviderForTypes(owner, $(['public.utf8-plain-text']))
            const board = $.NSPasteboard.pasteboardWithName('\(board.name.rawValue)')
            board.clearContents
            board.writeObjects($([item]))
            $.NSFileHandle.fileHandleWithStandardOutput.writeData($('ready').dataUsingEncoding(4))
            $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(20))
            """
        let owner = Process(), output = Pipe()
        owner.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
        owner.arguments = ["-l", "JavaScript", "-e", script]
        owner.standardOutput = output
        try owner.run()
        defer { owner.terminate() }
        XCTAssertEqual(output.fileHandleForReading.availableData, Data("ready".utf8))
        XCTAssertTrue(board.types?.contains(.string) == true, "the other process owns the clipboard")

        let start = Date()
        XCTAssertNil(PasteboardSnapshot.take(board, timeout: 0.3))
        XCTAssertTrue(TranscriptPromise(pasteboard: board, transcript: "dictated").write())
        XCTAssertLessThan(Date().timeIntervalSince(start), 1)
    }

    func testFindsThePasteKeyOnThisKeyboard() { XCTAssertNotNil(Inserter.virtualKey(for: "v")) }
}
