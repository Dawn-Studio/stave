import FlowCore
import XCTest
@testable import FlowHelper

/// The real program, spoken to as the app does: one JSON object per line. It gets no hotkeys, so it cannot start a recording.
final class ProgramTests: XCTestCase {
    private struct Ended: Error { let before: String }
    private var program: Process!
    private var input: Pipe!, output: Pipe!, errors: Pipe!
    private var pending = Data()

    override func setUpWithError() throws {
        program = Process(); input = Pipe(); output = Pipe(); errors = Pipe()
        program.executableURL = Bundle(for: Self.self).bundleURL.deletingLastPathComponent().appendingPathComponent("FlowHelper")
        program.standardInput = input
        program.standardOutput = output
        program.standardError = errors
        try program.run()
    }
    override func tearDown() { if program.isRunning { program.terminate() } }

    private func send(_ line: String) throws { try input.fileHandleForWriting.write(contentsOf: Data((line + "\n").utf8)) }

    /// The next event with this name. Stops the test when the program ends instead.
    private func event(_ name: String, where matches: ([String: Any]) -> Bool = { _ in true }) throws -> [String: Any] {
        let watchdog = DispatchWorkItem { [program] in program?.terminate() }
        DispatchQueue.global().asyncAfter(deadline: .now() + 10, execute: watchdog)
        defer { watchdog.cancel() }
        while true {
            while let end = pending.firstIndex(of: 0x0A) {
                let line = pending[pending.startIndex..<end]
                pending = Data(pending[pending.index(after: end)...])
                let value = try XCTUnwrap(try JSONSerialization.jsonObject(with: line) as? [String: Any])
                if value["event"] as? String == name, matches(value) { return value }
            }
            let more = output.fileHandleForReading.availableData
            guard !more.isEmpty else { throw Ended(before: name) }
            pending += more
        }
    }

    func testReportsItselfAndSurvivesCommandsItDoesNotUnderstand() throws {
        _ = try event("started")
        _ = try event("status")
        try send("not json with private words")
        try send(#"{"cmd":"fly"}"#)
        try send(#"{"words":"private words"}"#)
        try send(#"{"cmd":"status"}"#)
        let status = try event("status")
        XCTAssertTrue(["granted", "denied", "unknown"].contains(status["microphone"] as? String))
        try input.fileHandleForWriting.close()
        program.waitUntilExit()
        XCTAssertEqual(program.terminationStatus, 0, "it ends with the app")
        let log = String(decoding: errors.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        XCTAssertFalse(log.contains("private words"), "what it was sent never reaches the log")
    }

    func testARecordingThatCannotBeReadGetsAnAnswer() throws {
        try send(#"{"cmd":"retry","id":"a","path":"/nowhere/a.wav"}"#)
        let answer = try event("transcript")
        XCTAssertEqual(answer["id"] as? String, "a")
        XCTAssertEqual(answer["outcome"] as? String, "failed")
        XCTAssertEqual(answer["retry"] as? Bool, true)
    }

    func testSilenceNeverReachesTheSpeechModel() throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("stave-\(UUID().uuidString).wav")
        defer { try? FileManager.default.removeItem(at: url) }
        let writer = try WavWriter(url: url)
        try [Int16](repeating: 0, count: 48_000).withUnsafeBufferPointer { try writer.append($0) }
        try writer.close()
        try send(#"{"cmd":"retry","id":"quiet","path":"\#(url.path)"}"#)
        let answer = try event("transcript")
        XCTAssertEqual(answer["outcome"] as? String, "microphoneSilent")
        XCTAssertEqual(answer["seconds"] as? Double, 3)
    }

    func testAMeetingIsProcessedOrItsFailureReported() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("stave-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: folder) }
        for name in ["mic.wav", "system.wav"] {
            let writer = try WavWriter(url: folder.appendingPathComponent(name))
            try [Int16](repeating: 0, count: 32_000).withUnsafeBufferPointer { try writer.append($0) }
            try writer.close()
        }
        try send(#"{"cmd":"meetingProcess","id":"m","folder":"\#(folder.path)"}"#)
        let ready = try event("meeting") { $0["state"] as? String != "progress" }
        XCTAssertEqual(ready["state"] as? String, "ready")
        XCTAssertEqual(ready["seconds"] as? Double, 2)
        try send(#"{"cmd":"meetingProcess","id":"gone","folder":"/nowhere"}"#)
        let failed = try event("meeting") { $0["id"] as? String == "gone" }
        XCTAssertEqual(failed["state"] as? String, "failed")
        XCTAssertNotNil(failed["message"])
    }
}
