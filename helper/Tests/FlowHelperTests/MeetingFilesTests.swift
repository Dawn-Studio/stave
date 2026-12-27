import AVFoundation
import FlowCore
import XCTest
@testable import FlowHelper

/// The tracks here are too quiet to be speech, so no speech model is needed.
final class MeetingFilesTests: XCTestCase {
    private var folder: URL!

    override func setUpWithError() throws {
        folder = FileManager.default.temporaryDirectory.appendingPathComponent("stave-meeting-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }
    override func tearDownWithError() throws { try FileManager.default.removeItem(at: folder) }

    private func file(_ name: String) -> URL { folder.appendingPathComponent(name) }
    private var names: [String] { (try? FileManager.default.contentsOfDirectory(atPath: folder.path).sorted()) ?? [] }

    private func write(_ name: String, seconds: Double, hertz: Double) throws {
        let writer = try WavWriter(url: file(name))
        let samples = (0..<Int(seconds * 16_000)).map { Int16(40 * sin(Double($0) * 2 * .pi * hertz / 16_000)) }
        try samples.withUnsafeBufferPointer { try writer.append($0) }
        try writer.close()
    }

    private func process() async throws -> MeetingProcessor.Result {
        try await MeetingProcessor.run(folder: folder, transcriber: Transcriber(), speakerModel: nil) { _ in }
    }

    /// How many times a second the wave goes up through zero.
    private func pitch(_ samples: [Float]) -> Double {
        let middle = Array(samples[8_000..<24_000])
        return Double(zip(middle, middle.dropFirst()).filter { $0 < 0 && $1 >= 0 }.count)
    }

    private func channels(_ url: URL) throws -> [[Float]] {
        let audio = try AVAudioFile(forReading: url)
        let buffer = AVAudioPCMBuffer(pcmFormat: audio.processingFormat, frameCapacity: AVAudioFrameCount(audio.length))!
        try audio.read(into: buffer)
        return (0..<Int(audio.processingFormat.channelCount)).map { Array(UnsafeBufferPointer(start: buffer.floatChannelData![$0], count: Int(buffer.frameLength))) }
    }

    func testTheSmallCopyKeepsMeOnTheLeftAndTheOthersOnTheRight() async throws {
        try write("mic.wav", seconds: 3, hertz: 200)
        try write("system.wav", seconds: 2, hertz: 500)
        let result = try await process()
        XCTAssertEqual(result.seconds, 3, accuracy: 0.01)
        XCTAssertNil(result.warning)
        XCTAssertEqual(names, ["audio.m4a", "transcript.json"], "the large files go once the small one is complete")
        let sides = try channels(file("audio.m4a"))
        XCTAssertEqual(sides.count, 2)
        XCTAssertEqual(pitch(sides[0]), 200, accuracy: 10)
        XCTAssertEqual(pitch(sides[1]), 500, accuracy: 10)
        for name in names {
            XCTAssertEqual(try FileManager.default.attributesOfItem(atPath: file(name).path)[.posixPermissions] as? Int, 0o600, "\(name) is private")
        }
    }

    func testTranscribingAgainWorksFromTheSmallCopyAndLeavesNothingBehind() async throws {
        try write("mic.wav", seconds: 3, hertz: 200)
        try write("system.wav", seconds: 3, hertz: 500)
        _ = try await process()
        let before = try Data(contentsOf: file("audio.m4a"))
        let again = try await process()
        XCTAssertEqual(again.seconds, 3, accuracy: 0.2)
        XCTAssertEqual(names, ["audio.m4a", "transcript.json"])
        XCTAssertEqual(try Data(contentsOf: file("audio.m4a")), before, "the recording is never written twice")
    }

    func testARecordingIsKeptWhenItCannotBeProcessed() async throws {
        try write("mic.wav", seconds: 2, hertz: 200)
        try Data(repeating: 7, count: 5_000).write(to: file("system.wav"))
        do { _ = try await process(); XCTFail("a damaged track went unnoticed") } catch {}
        XCTAssertEqual(names, ["mic.wav", "system.wav"])

        try FileManager.default.removeItem(at: file("mic.wav"))
        try Data(repeating: 7, count: 5_000).write(to: file("audio.m4a"))
        do { _ = try await process(); XCTFail("a damaged recording went unnoticed") } catch {}
        XCTAssertEqual(names, ["audio.m4a", "system.wav"], "no temporary files stay")
    }

    func testSaysWhichSideWasMissing() async throws {
        try write("mic.wav", seconds: 2, hertz: 200)
        try write("system.wav", seconds: 0, hertz: 500)
        let warning = try await process().warning
        XCTAssertEqual(warning, "Nothing was heard from the others")

        try FileManager.default.removeItem(at: file("audio.m4a"))
        try write("mic.wav", seconds: 0, hertz: 200)
        try write("system.wav", seconds: 2, hertz: 500)
        let other = try await process().warning
        XCTAssertEqual(other, "Your microphone delivered no sound")
    }
}
