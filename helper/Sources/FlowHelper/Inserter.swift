import AppKit
import Carbon.HIToolbox
import FlowCore

/// Puts text into the app the user is working in.
///
/// Clipboard hand-over on demand, typing in Chromium browsers and the layout-aware key lookup are adapted
/// from OpenWhispr's macos-fast-paste.swift (MIT, see THIRD_PARTY.md).
enum Inserter {
    enum Result: String {
        case typed, pasted
        /// ⌘V was sent but the app never read the clipboard. The text is left there.
        case unread
        /// Something else was copied before the app read the text. That copy stays.
        case interrupted
        /// Not allowed to send keys. The text is left on the clipboard.
        case copied
        /// The user moved to another app while speaking. Nothing was inserted.
        case targetChanged
    }

    static var canPostEvents: Bool { AXIsProcessTrusted() || CGPreflightPostEventAccess() }

    static func insert(_ text: String, expectedPid: pid_t?) -> Result {
        let frontmost = NSWorkspace.shared.frontmostApplication
        if let expectedPid, frontmost?.processIdentifier != expectedPid { return .targetChanged }
        guard canPostEvents, let pasteKey = virtualKey(for: "v") else {
            copy(text)
            return .copied
        }
        if let frontmost, let bundleId = frontmost.bundleIdentifier, TypingPlan.isChromiumBrowser(bundleId),
           keyboardIsPlainLayout(), let chunks = TypingPlan.chunks(for: text) {
            type(chunks, into: frontmost.processIdentifier)
            return .typed
        }
        let saved = PasteboardSnapshot.take(.general, timeout: 0.4)
        let promise = TranscriptPromise(pasteboard: .general, transcript: text)
        // The clipboard can take a moment. By now another app may be in front.
        if let expectedPid, NSWorkspace.shared.frontmostApplication?.processIdentifier != expectedPid { return .targetChanged }
        guard promise.write() else { copy(text); return .copied }
        post(pasteKey, flags: .maskCommand)
        guard promise.waitForRead(timeout: 1.5) else {
            return promise.leaveText() ? .unread : .interrupted
        }
        // Some apps read the clipboard more than once per paste.
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.12))
        if promise.stillOwnsPasteboard { saved?.restore() }
        return .pasted
    }

    /// Nobody asked for this copy, so it stays on this Mac and out of clipboard managers.
    static func copy(_ text: String, to pasteboard: NSPasteboard = .general) {
        pasteboard.prepareForNewContents(with: .currentHostOnly)
        pasteboard.setString(text, forType: .string)
        pasteboard.setData(Data(), forType: .transient)
    }

    /// Marks the keys this app sends, so that its own hotkeys ignore them.
    static let ownEvent: Int64 = 0x4F57_4E46

    private static func post(_ key: CGKeyCode, flags: CGEventFlags) {
        for down in [true, false] {
            guard let event = CGEvent(keyboardEventSource: nil, virtualKey: key, keyDown: down) else { return }
            event.flags = flags
            event.setIntegerValueField(.eventSourceUserData, value: ownEvent)
            event.post(tap: .cgSessionEventTap)
            if down { usleep(8000) }
        }
    }

    private static func type(_ chunks: [[UniChar]], into pid: pid_t) {
        for chunk in chunks {
            for down in [true, false] {
                guard let event = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down) else { return }
                event.flags = []
                event.setIntegerValueField(.eventSourceUserData, value: ownEvent)
                event.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: chunk)
                event.postToPid(pid)
            }
            usleep(2000)
        }
    }

    /// Input methods such as Pinyin compose typed keys instead of inserting them.
    private static func keyboardIsPlainLayout() -> Bool {
        guard let source = TISCopyCurrentKeyboardInputSource()?.takeRetainedValue(),
              let type = TISGetInputSourceProperty(source, kTISPropertyInputSourceType) else { return false }
        return Unmanaged<CFString>.fromOpaque(type).takeUnretainedValue() == kTISTypeKeyboardLayout
    }

    /// The key that produces `character` with ⌘ held on the current layout (Russian, Dvorak...).
    static func virtualKey(for character: String) -> CGKeyCode? {
        func layoutData(_ source: TISInputSource?) -> Data? {
            guard let source, let pointer = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData)
            else { return nil }
            return Unmanaged<CFData>.fromOpaque(pointer).takeUnretainedValue() as Data
        }
        func find(in data: Data?) -> CGKeyCode? {
            data?.withUnsafeBytes { raw in
                guard let layout = raw.baseAddress?.assumingMemoryBound(to: UCKeyboardLayout.self) else { return nil }
                for code in 0..<128 {
                    var dead: UInt32 = 0
                    var length = 0
                    var output = [UniChar](repeating: 0, count: 4)
                    let status = UCKeyTranslate(
                        layout, UInt16(code), UInt16(kUCKeyActionDisplay), UInt32(cmdKey) >> 8,
                        UInt32(LMGetKbdType()), OptionBits(kUCKeyTranslateNoDeadKeysBit), &dead, 4, &length, &output)
                    if status == noErr, String(utf16CodeUnits: output, count: length) == character {
                        return CGKeyCode(code)
                    }
                }
                return nil
            }
        }
        return find(in: layoutData(TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue()))
            ?? find(in: layoutData(TISCopyCurrentASCIICapableKeyboardLayoutInputSource()?.takeRetainedValue()))
    }
}

/// Everything on the clipboard, so images, files and rich text survive a dictation.
struct PasteboardSnapshot {
    private let pasteboard: NSPasteboard
    private let items: [[(NSPasteboard.PasteboardType, Data)]]

    /// Copied data can be a promise by another process that never answers (seen with a running iOS Simulator),
    /// and AppKit then waits for up to two minutes. Better to lose the old clipboard than to freeze.
    static func take(_ pasteboard: NSPasteboard, timeout: TimeInterval) -> PasteboardSnapshot? {
        final class Box: @unchecked Sendable { var snapshot: PasteboardSnapshot? }
        let box = Box()
        let done = DispatchSemaphore(value: 0)
        Thread.detachNewThread {
            box.snapshot = PasteboardSnapshot(pasteboard)
            done.signal()
        }
        return done.wait(timeout: .now() + timeout) == .success ? box.snapshot : nil
    }

    init(_ pasteboard: NSPasteboard) {
        self.pasteboard = pasteboard
        items = (pasteboard.pasteboardItems ?? []).map { item in
            item.types.compactMap { type in item.data(forType: type).map { (type, $0) } }
        }
    }

    func restore() {
        // What a password manager marked as private must not go to other devices because of a dictation.
        let isPrivate = items.joined().contains { $0.0 == .transient || $0.0 == .concealed }
        pasteboard.prepareForNewContents(with: isPrivate ? .currentHostOnly : [])
        let copies = items.filter { !$0.isEmpty }.map { entries in
            let item = NSPasteboardItem()
            for (type, data) in entries { item.setData(data, forType: type) }
            return item
        }
        if !copies.isEmpty { pasteboard.writeObjects(copies) }
    }
}

/// Supplies the text only when an app asks for it, which shows that the paste arrived.
/// Marked transient so clipboard managers ignore it, and kept off Universal Clipboard.
final class TranscriptPromise: NSObject, NSPasteboardItemDataProvider {
    private let pasteboard: NSPasteboard
    private let transcript: String
    private let item = NSPasteboardItem()
    private var changeCount = 0
    private var wasRead = false

    init(pasteboard: NSPasteboard, transcript: String) {
        self.pasteboard = pasteboard
        self.transcript = transcript
    }

    var stillOwnsPasteboard: Bool { pasteboard.changeCount == changeCount }

    func write() -> Bool {
        changeCount = pasteboard.prepareForNewContents(with: .currentHostOnly)
        item.setData(Data(), forType: .transient)
        item.setDataProvider(self, forTypes: [.string])
        return pasteboard.writeObjects([item])
    }

    func pasteboard(_ pasteboard: NSPasteboard?, item: NSPasteboardItem,
                    provideDataForType type: NSPasteboard.PasteboardType) {
        item.setString(transcript, forType: type)
        wasRead = true
    }

    func waitForRead(timeout: TimeInterval) -> Bool {
        let deadline = Date(timeIntervalSinceNow: timeout)
        while !wasRead, stillOwnsPasteboard, Date() < deadline {
            RunLoop.current.run(mode: .default, before: Date(timeIntervalSinceNow: 0.01))
        }
        return wasRead
    }

    /// False when the clipboard already holds something else.
    func leaveText() -> Bool {
        guard stillOwnsPasteboard else { return false }
        item.setString(transcript, forType: .string)
        return true
    }
}

/// See nspasteboard.org.
extension NSPasteboard.PasteboardType {
    static let transient = Self("org.nspasteboard.TransientType")
    static let concealed = Self("org.nspasteboard.ConcealedType")
}
