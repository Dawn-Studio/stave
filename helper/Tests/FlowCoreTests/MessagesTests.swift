import XCTest
@testable import FlowCore

/// `messages.json` is also read by `app/src/main/protocol.test.ts`, so the two sides cannot drift apart.
final class MessagesTests: XCTestCase {
    private func examples(_ list: String) throws -> [[String: Any]] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("messages.json")
        let all = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: [[String: Any]]]
        return try XCTUnwrap(all?[list])
    }

    func testCommands() throws {
        let commands = try examples("commands").map { try JSONDecoder().decode(Command.self, from: JSONSerialization.data(withJSONObject: $0)) }
        XCTAssertEqual(commands.count, 10)
        guard case .configure(let configuration) = commands[0] else { return XCTFail() }
        XCTAssertEqual(configuration.hotkeys, [Hotkey(modifiers: [.rightOption])])
        XCTAssertEqual(configuration.pasteHotkey, Hotkey(modifiers: [.control, .option], key: 9))
        XCTAssertNil(configuration.microphone)
        XCTAssertEqual(commands[2], .retry(id: "a", path: "/r/a.wav"))
        XCTAssertEqual(commands[3], .chooseHotkey(.paste))
        XCTAssertEqual(commands[5], .meetingStart(id: "m", folder: "/f", elapsed: 12.5))
        XCTAssertEqual(commands[9], .status)
        XCTAssertThrowsError(try JSONDecoder().decode(Command.self, from: Data(#"{"cmd":"nonsense"}"#.utf8)))
        XCTAssertThrowsError(try JSONDecoder().decode(Command.self, from: Data(#"{"cmd":"retry","id":"a"}"#.utf8)))
    }

    func testEvents() throws {
        var full = Event.Transcript(id: "a", seconds: 2)
        full.text = "t"; full.message = "m"; full.retry = true; full.app = "Notes"; full.pid = 7
        full.device = "Mic"; full.releasedAt = 1.5; full.transcribeMs = 50
        var cancelled = Event.Transcript(id: "b", seconds: 9)
        cancelled.outcome = .cancelled
        let events: [Event] = [
            .started, .pasteLast,
            .status(.init(microphone: "granted", insertion: "denied", systemAudio: "unknown",
                          devices: [.init(uid: "u", name: "Mic")], activeDevice: "Mic", globeKeyBusy: true)),
            .model(.failed, message: "why"), .state(.recording, id: "a"), .level(0.5), .live(text: "one two", tentative: 1),
            .notice("n"), .error("e"),
            .hotkey(.progress("Fn")), .hotkey(.rejected("no")), .hotkey(.cancelled), .hotkey(.done(Hotkey(modifiers: [.fn, .shift]), label: "Fn ⇧")),
            .transcript(full), .transcript(cancelled), .inserted(id: "a", result: "pasted", totalMs: 210), .meetingLevel(mic: 0.5, system: 0.25),
            .meeting(id: "m", .recording(warning: "w")), .meeting(id: "m", .startFailed("x")), .meeting(id: "m", .problem("x")), .meeting(id: "m", .stopped),
            .meeting(id: "m", .progress(0.5)), .meeting(id: "m", .ready(lines: 2, seconds: 67, warning: "w")), .meeting(id: "m", .failed("x")),
        ]
        let expected = try examples("events")
        XCTAssertEqual(events.count, expected.count)
        for (event, example) in zip(events, expected) {
            let written = try JSONSerialization.jsonObject(with: JSONEncoder().encode(event)) as? NSDictionary
            XCTAssertEqual(written, example as NSDictionary)
        }
    }
}
