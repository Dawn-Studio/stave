import FlowCore
import Foundation

/// `FlowHelper bench <model-dir> [--vocab a,b] file.wav...` — offline accuracy and speed check.
enum Bench {
    static func run(_ arguments: [String]) async {
        var arguments = arguments
        guard !arguments.isEmpty else { print("usage: bench <model-dir> [--vocab a,b] file.wav..."); exit(2) }
        let model = URL(fileURLWithPath: arguments.removeFirst())
        let transcriber = Transcriber()
        do {
            if arguments.first == "--vocab", arguments.count > 1 {
                await transcriber.setVocabulary(arguments[1].split(separator: ",").map(String.init))
                arguments.removeFirst(2)
            }
            let start = Date()
            try await transcriber.load(directory: model)
            print("load \(Int(Date().timeIntervalSince(start) * 1000)) ms")
            for path in arguments {
                let samples = try WavWriter.readSamples(url: URL(fileURLWithPath: path))
                var times: [Double] = []
                var text = ""
                for _ in 0..<5 {
                    let output = try await transcriber.transcribe(samples)
                    times.append(output.milliseconds)
                    text = output.text
                }
                times.sort()
                print(String(format: "%5.1fs audio | median %4.0f ms, max %4.0f ms | ",
                             Double(samples.count) / 16000, times[2], times[4]) + text)
            }
        } catch {
            print("error: \(error.localizedDescription)")
            exit(1)
        }
    }

    /// `FlowHelper microphone-test` — opens and closes the real microphone and reports how long closing takes.
    /// Nothing is kept.
    static func microphone() -> Never {
        let recorder = Recorder()
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("microphone-test-\(UUID().uuidString).wav")
        func record(_ seconds: Double, restartAtOnce: Bool = false) {
            do { try recorder.start(url: url, preferredUID: nil) } catch { print("start failed: \(error)"); return }
            Thread.sleep(forTimeInterval: seconds)
            let stoppedAt = Date(), done = DispatchSemaphore(value: 0)
            recorder.stop(tail: 0.12) {
                print(String(format: "%.2f s held: closed after %.0f ms, %.2f s of audio",
                             seconds, Date().timeIntervalSince(stoppedAt) * 1000, Double($0.samples.count) / 16_000))
                done.signal()
            }
            if !restartAtOnce { done.wait() }
        }
        for seconds in [0.05, 0.3, 1, 2] { record(seconds) }
        print("second press right after the first:")
        record(0.5, restartAtOnce: true)
        record(1)
        try? FileManager.default.removeItem(at: url)
        exit(0)
    }

    /// Replays a file as if it were being spoken and prints the words that would show on screen.
    static func live(_ model: String, _ path: String) async {
        let transcriber = Transcriber()
        guard (try? await transcriber.load(directory: URL(fileURLWithPath: model))) != nil,
              let samples = try? WavWriter.readSamples(url: URL(fileURLWithPath: path)) else { print("could not load"); exit(1) }
        var reader = LiveReader(transcriber: transcriber)
        var slowest = 0.0, reads = 0
        for end in stride(from: 5_600, through: samples.count, by: 5_600) {
            let start = Date()
            let changed = await reader.step(Array(samples[reader.preview.windowStart..<end]))
            slowest = max(slowest, Date().timeIntervalSince(start))
            reads += 1
            if changed, reads % 8 == 0 || end + 5_600 > samples.count {
                let words = reader.preview.text.split(separator: " ")
                let solid = words.count - reader.preview.tentativeWords
                print(String(format: "%5.1fs ", Double(end) / 16_000) + words.prefix(solid).suffix(14).joined(separator: " ")
                    + " [" + words.dropFirst(solid).joined(separator: " ") + "]")
            }
        }
        print("slowest read \(Int(slowest * 1000)) ms")
        print("live:  " + reader.preview.text)
        print("final: " + ((try? await transcriber.transcribe(samples).text) ?? ""))
    }
}
