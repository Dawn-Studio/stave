import XCTest
@testable import FlowCore

final class SpeechTests: XCTestCase {
    private func tone(_ seconds: Double, _ level: Float) -> [Float] {
        (0..<Int(seconds * 16_000)).map { sin(Float($0) * 0.2) * level }
    }

    private func chunks(of audio: [Float]) -> [Range<Int>] { Speech.chunks(count: audio.count) { Array(audio[$0]) } }

    func testChunksSkipSilenceAndSplitLongSpeechAtTheQuietSpot() {
        let audio = tone(3, 0) + tone(2, 0.2) + tone(5, 0.0002) + tone(18, 0.2) + tone(0.3, 0.001) + tone(15, 0.2)
        let chunks = chunks(of: audio)
        XCTAssertEqual(chunks.count, 3)
        XCTAssertEqual(Double(chunks[0].lowerBound) / 16_000, 2.75, accuracy: 0.1)
        XCTAssertEqual(Double(chunks[1].upperBound) / 16_000, 28.15, accuracy: 0.15, "cut in the short pause")
        XCTAssertEqual(chunks[1].upperBound, chunks[2].lowerBound, "nothing lost at the cut")
        XCTAssertTrue(chunks.allSatisfy { $0.count <= 25 * 16_000 })
    }

    func testSilenceHasNoChunks() {
        XCTAssertEqual(chunks(of: tone(10, 0)), [])
        XCTAssertEqual(chunks(of: []), [])
    }

    func testClockFillsOnlyRealGaps() {
        XCTAssertEqual(TrackClock.missingSamples(elapsed: 10, written: 159_000, incoming: 320), 0, "normal jitter")
        XCTAssertEqual(TrackClock.missingSamples(elapsed: 10, written: 80_000, incoming: 320), 79_680)
        XCTAssertEqual(TrackClock.missingSamples(elapsed: 10, written: 170_000, incoming: 320), 0)
    }
}

final class LivePreviewTests: XCTestCase {
    func testWordsSettleWhenTwoReadsAgree() {
        var preview = LivePreview()
        preview.read("Fix the")
        XCTAssertEqual(preview.tentativeWords, 2)
        preview.read("fix the log in")
        XCTAssertEqual(preview.text, "fix the log in")
        XCTAssertEqual(preview.tentativeWords, 2)
        preview.read("Fix the login page.")
        XCTAssertEqual(preview.tentativeWords, 2, "'log in' became 'login'")
    }

    func testFreezeKeepsEarlierWords() {
        var preview = LivePreview()
        preview.read("One two three")
        preview.freeze("One two.", upTo: 1000)
        preview.read("Three")
        XCTAssertEqual(preview.text, "One two. Three")
        XCTAssertEqual(preview.windowStart, 1000)
        XCTAssertEqual(preview.tentativeWords, 1)
        preview.freeze("Three", upTo: 2000)
        preview.read("four five six seven")
        XCTAssertEqual(preview.tentativeWords, 2, "words already on screen do not turn grey after a cut")
    }
}

final class MeetingTranscriptTests: XCTestCase {
    private typealias T = MeetingTranscript
    private func words(_ text: String, at start: Double) -> [T.Word] {
        text.split(separator: " ").enumerated().map { T.Word(String($1), start + Double($0) * 0.3, start + Double($0) * 0.3 + 0.28) }
    }

    func testInterleavesSpeakersInOrder() {
        let lines = T.build(
            mine: words("Can you send the invoice?", at: 5),
            theirs: words("Hello everyone.", at: 0) + words("Yes, on Friday.", at: 8) + words("Thanks both.", at: 12),
            turns: [.init(speaker: 4, start: 0, end: 1), .init(speaker: 2, start: 7.9, end: 9), .init(speaker: 4, start: 12, end: 13)])
        XCTAssertEqual(lines.map(\.speaker), ["1", "me", "2", "1"])
        XCTAssertEqual(lines[1].text, "Can you send the invoice?")
    }

    func testEchoIsDroppedButMyWordsStay() {
        let theirs = words("We should move the launch to next Thursday.", at: 10)
        let echo = words("we should move the lunch to next Thursday.", at: 10.2)
        let lines = T.build(mine: echo + words("Fine by me.", at: 14), theirs: theirs, turns: [])
        XCTAssertEqual(lines.map(\.speaker), ["1", "me"])
        XCTAssertEqual(lines[1].text, "Fine by me.")
    }

    func testRepeatingSomethingLaterIsNotEcho() {
        let lines = T.build(mine: words("next Thursday works then.", at: 16), theirs: words("Is next Thursday good?", at: 10), turns: [])
        XCTAssertEqual(lines.count, 2)
    }

    func testMyInterruptionSplitsTheirSpeech() {
        let lines = T.build(mine: words("Sorry, which one?", at: 2.3),
                            theirs: words("First the design.", at: 1) + words("The second design.", at: 3.6), turns: [])
        XCTAssertEqual(lines.map(\.speaker), ["1", "me", "1"])
    }

    func testEmpty() { XCTAssertEqual(T.build(mine: [], theirs: [], turns: []), []) }
}
