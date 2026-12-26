import Foundation

/// One JSON object per line: commands on stdin, events on stdout. Anything else goes to stderr.
enum IPC {
    private static let lock = NSLock()

    static func send(_ event: String, _ fields: [String: Any] = [:]) {
        var object = fields
        object["event"] = event
        guard var data = try? JSONSerialization.data(withJSONObject: object) else { return }
        data.append(0x0A)
        lock.lock()
        defer { lock.unlock() }
        try? FileHandle.standardOutput.write(contentsOf: data)
    }

    static func log(_ message: String) {
        try? FileHandle.standardError.write(contentsOf: Data((message + "\n").utf8))
    }

    /// Calls `handler` on the main thread for each command; `onClose` when the app has gone away.
    static func listen(handler: @escaping ([String: Any]) -> Void, onClose: @escaping () -> Void) {
        Thread.detachNewThread {
            while let line = readLine() {
                guard let object = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any]
                else { log("ignored a malformed command"); continue }
                DispatchQueue.main.async { handler(object) }
            }
            DispatchQueue.main.async(execute: onClose)
        }
    }
}
