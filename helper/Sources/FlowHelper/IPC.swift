import FlowCore
import Foundation

/// One JSON object per line: commands on stdin, events on stdout. Anything else goes to stderr.
enum IPC {
    private static let lock = NSLock()

    static func send(_ event: Event) {
        guard var data = try? JSONEncoder().encode(event) else { return log("an event could not be written") }
        data.append(0x0A)
        lock.lock()
        defer { lock.unlock() }
        try? FileHandle.standardOutput.write(contentsOf: data)
    }

    /// Goes to the app's log file. Never put dictated text in it.
    static func log(_ message: String) {
        try? FileHandle.standardError.write(contentsOf: Data((message + "\n").utf8))
    }

    /// Calls `handler` on the main thread for each command; `onClose` when the app has gone away.
    static func listen(handler: @escaping (Command) -> Void, onClose: @escaping () -> Void) {
        Thread.detachNewThread {
            while let line = readLine() {
                do {
                    let command = try JSONDecoder().decode(Command.self, from: Data(line.utf8))
                    DispatchQueue.main.async { handler(command) }
                } catch DecodingError.dataCorrupted(let context) {
                    log("ignored a command: \(context.debugDescription)")
                } catch { log("ignored a malformed command") }
            }
            DispatchQueue.main.async(execute: onClose)
        }
    }
}
