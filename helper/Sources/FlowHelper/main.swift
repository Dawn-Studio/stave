import AppKit

let arguments = Array(CommandLine.arguments.dropFirst())
if arguments.first == "bench" {
    Task { await Bench.run(Array(arguments.dropFirst())); exit(0) }
    dispatchMain()
}
if arguments.first == "microphone-test" { Bench.microphone() }
if arguments.first == "pasteboard-test" { PasteboardTest.run() }
if arguments.count == 2, arguments[0] == "stuck-pasteboard-owner" { PasteboardTest.runStuckOwner(arguments[1]) }

if arguments.first == "meeting", arguments.count >= 3 {
    // FlowHelper meeting <folder with mic.wav and system.wav> <speech model> [speaker model]
    Task {
        do {
            let transcriber = Transcriber()
            try await transcriber.load(directory: URL(fileURLWithPath: arguments[2]))
            let start = Date()
            let result = try await MeetingProcessor.run(
                folder: URL(fileURLWithPath: arguments[1]), transcriber: transcriber,
                speakerModel: arguments.count > 3 ? URL(fileURLWithPath: arguments[3]) : nil) { _ in }
            print("\(result) in \(Date().timeIntervalSince(start)) s")
            exit(0)
        } catch { print("failed: \(error)"); exit(1) }
    }
    dispatchMain()
}
if arguments.first == "live", arguments.count == 3 { Task { await Bench.live(arguments[1], arguments[2]); exit(0) }; dispatchMain() }

let application = NSApplication.shared
application.setActivationPolicy(.prohibited)
let controller = Controller()
controller.start()
application.run()
