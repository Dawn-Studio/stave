import AppKit
import Carbon
import FlowCore

/// Modifier keys are only listened to, never blocked. A normal key with modifiers is registered with macOS, which
/// keeps it from other apps. Besides that only Esc is swallowed while recording, and every key while choosing a hotkey.
final class HotkeyMonitor {
    /// With the time the key really moved. Handling can lag behind it, and a tap must not turn into a hold.
    var onDown: ((TimeInterval) -> Void)?
    var onUp: ((TimeInterval) -> Void)?
    var onOtherKey: ((TimeInterval) -> Void)?
    var onEscape: (() -> Void)?
    var onPaste: (() -> Void)?

    private(set) var hotkeys: [Hotkey] = []
    private(set) var paste: Hotkey?
    private static let pasteId: UInt32 = 1000
    private var tracker = ModifierTracker(hotkeys: [])
    private var registered: [EventHotKeyRef] = []
    /// The registered hotkey that is held, by its place in the list.
    private var heldKey: UInt32?
    private var monitors: [Any] = []
    private var escapeTap: CFMachPort?
    private var escapeSource: CFRunLoopSource?
    private var chooser: HotkeyChooser?

    func start() {
        // Global monitors miss events sent to our own windows; the app never takes focus here, so that is fine.
        if let monitor = NSEvent.addGlobalMonitorForEvents(matching: .flagsChanged, handler: { [weak self] event in
            guard let self, let change = tracker.update(Modifier.pressed(rawFlags: event.modifierFlags.rawValue)), chooser == nil, heldKey == nil else { return }
            switch change {
            case .down: onDown?(event.timestamp)
            case .up: onUp?(event.timestamp)
            case .other: onOtherKey?(event.timestamp)
            }
        }) { monitors.append(monitor) }
        if let monitor = NSEvent.addGlobalMonitorForEvents(matching: .keyDown, handler: { [weak self] event in
            guard let self, chooser == nil, event.cgEvent?.getIntegerValueField(.eventSourceUserData) != Inserter.ownEvent else { return }
            if event.keyCode == 53 { if escapeTap == nil { onEscape?() } } else if heldKey == nil { onOtherKey?(event.timestamp) }
        }) { monitors.append(monitor) }

        var kinds = [kEventHotKeyPressed, kEventHotKeyReleased].map { EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32($0)) }
        InstallEventHandler(GetEventDispatcherTarget(), { _, event, context in
            guard let event, let context else { return OSStatus(eventNotHandledErr) }
            let monitor = Unmanaged<HotkeyMonitor>.fromOpaque(context).takeUnretainedValue()
            var id = EventHotKeyID()
            GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil, MemoryLayout<EventHotKeyID>.size, nil, &id)
            monitor.registeredKey(id.id, isDown: GetEventKind(event) == UInt32(kEventHotKeyPressed), at: GetEventTime(event))
            return noErr
        }, kinds.count, &kinds, Unmanaged.passUnretained(self).toOpaque(), nil)
    }

    /// One hotkey at a time: while one is held, the others do nothing.
    private func registeredKey(_ id: UInt32, isDown: Bool, at time: TimeInterval) {
        if id == Self.pasteId {
            if isDown { onPaste?() }
        } else if isDown {
            guard heldKey == nil, !tracker.isDown else { return }
            heldKey = id
            onDown?(time)
        } else if heldKey == id {
            heldKey = nil
            onUp?(time)
        }
    }

    /// Returns the ones macOS does not accept.
    func use(_ next: [Hotkey], paste: Hotkey?) -> [Hotkey] {
        hotkeys = next
        self.paste = paste
        tracker.hotkeys = next
        return register()
    }

    @discardableResult
    private func register() -> [Hotkey] {
        registered.forEach { UnregisterEventHotKey($0) }
        registered = []
        heldKey = nil
        guard chooser == nil else { return [] }
        let all = hotkeys.enumerated().map { (UInt32($0), $1) } + (paste.map { [(Self.pasteId, $0)] } ?? [])
        return all.compactMap { id, hotkey in
            guard let key = hotkey.key else { return nil }
            var reference: EventHotKeyRef?
            let status = RegisterEventHotKey(UInt32(key), hotkey.carbonModifiers, EventHotKeyID(signature: 0x4F57_4E46, id: id), GetEventDispatcherTarget(), 0, &reference)
            guard status == noErr, let reference else { return hotkey }
            registered.append(reference)
            return nil
        }
    }

    /// Reads the next key presses as a new hotkey. Reports progress until it is done or cancelled.
    func choose(for use: Hotkey.Use, _ report: @escaping (HotkeyCapture.Outcome) -> Void) {
        stopChoosing()
        let usedByMacOS = Hotkey.usedByMacOS()
        let capture = HotkeyCapture { [hotkeys, paste] in $0.problem(for: use, hotkeys: hotkeys, paste: paste, usedByMacOS: usedByMacOS) }
        chooser = HotkeyChooser(capture: capture) { [weak self] outcome in
            switch outcome {
            case .done, .cancelled: self?.stopChoosing()
            default: break
            }
            report(outcome)
        }
        if chooser == nil { report(.rejected("Accessibility access is needed first")); report(.cancelled) } else { register() }
    }

    func stopChoosing() {
        guard let chooser else { return }
        chooser.stop()
        self.chooser = nil
        register()
    }

    func captureEscape(_ enabled: Bool) {
        if !enabled {
            if let escapeTap { CGEvent.tapEnable(tap: escapeTap, enable: false); CFMachPortInvalidate(escapeTap) }
            if let escapeSource { CFRunLoopRemoveSource(CFRunLoopGetMain(), escapeSource, .commonModes) }
            escapeTap = nil
            escapeSource = nil
            return
        }
        guard escapeTap == nil else { return }
        let tap = CGEvent.tapCreate(
            tap: .cgSessionEventTap, place: .headInsertEventTap, options: .defaultTap,
            eventsOfInterest: 1 << CGEventType.keyDown.rawValue,
            callback: { _, type, event, context in
                let monitor = Unmanaged<HotkeyMonitor>.fromOpaque(context!).takeUnretainedValue()
                if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
                    if let tap = monitor.escapeTap { CGEvent.tapEnable(tap: tap, enable: true) }
                    return Unmanaged.passUnretained(event)
                }
                guard type == .keyDown, event.getIntegerValueField(.keyboardEventKeycode) == 53 else {
                    return Unmanaged.passUnretained(event)
                }
                DispatchQueue.main.async { monitor.onEscape?() }
                return nil
            },
            userInfo: Unmanaged.passUnretained(self).toOpaque())
        guard let tap else { return }  // No permission: Esc still cancels through the monitor above.
        escapeTap = tap
        escapeSource = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
        CFRunLoopAddSource(CFRunLoopGetMain(), escapeSource, .commonModes)
    }
}

private final class HotkeyChooser {
    private var capture: HotkeyCapture
    private let report: (HotkeyCapture.Outcome) -> Void
    private var tap: CFMachPort?
    private var source: CFRunLoopSource?

    init?(capture: HotkeyCapture, report: @escaping (HotkeyCapture.Outcome) -> Void) {
        self.capture = capture
        self.report = report
        let mask = [CGEventType.keyDown, .keyUp, .flagsChanged].reduce(CGEventMask(0)) { $0 | 1 << $1.rawValue }
        tap = CGEvent.tapCreate(
            tap: .cgSessionEventTap, place: .headInsertEventTap, options: .defaultTap, eventsOfInterest: mask,
            callback: { _, type, event, context in
                let chooser = Unmanaged<HotkeyChooser>.fromOpaque(context!).takeUnretainedValue()
                let pressed = Modifier.pressed(rawFlags: UInt(event.flags.rawValue))
                let code = UInt16(event.getIntegerValueField(.keyboardEventKeycode))
                switch type {
                case .flagsChanged:
                    DispatchQueue.main.async { [weak chooser] in chooser?.handle { $0.modifiers(pressed) } }
                    return Unmanaged.passUnretained(event)
                case .keyDown:
                    if event.getIntegerValueField(.keyboardEventAutorepeat) == 0 {
                        DispatchQueue.main.async { [weak chooser] in chooser?.handle { $0.key(code, pressed) } }
                    }
                    return nil
                case .keyUp: return nil
                default:
                    if let tap = chooser.tap { CGEvent.tapEnable(tap: tap, enable: true) }
                    return Unmanaged.passUnretained(event)
                }
            },
            userInfo: Unmanaged.passUnretained(self).toOpaque())
        guard let tap else { return nil }
        source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
        CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
        // Never keep the keyboard for long.
        DispatchQueue.main.asyncAfter(deadline: .now() + 15) { [weak self] in self?.handle { _ in .cancelled } }
    }

    private func handle(_ step: (inout HotkeyCapture) -> HotkeyCapture.Outcome?) {
        guard tap != nil, let outcome = step(&capture) else { return }
        report(outcome)
    }

    func stop() {
        if let tap { CGEvent.tapEnable(tap: tap, enable: false); CFMachPortInvalidate(tap) }
        if let source { CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes) }
        tap = nil
        source = nil
    }
}

extension Hotkey {
    private static let carbon: [(Modifier, Int)] = [(.control, controlKey), (.option, optionKey), (.shift, shiftKey), (.command, cmdKey), (.fn, Int(kEventKeyModifierFnMask))]

    var carbonModifiers: UInt32 { UInt32(Self.carbon.filter { modifiers.contains($0.0) }.reduce(0) { $0 | $1.1 }) }

    /// Shortcuts that are switched on in System Settings, such as Spotlight.
    static func usedByMacOS() -> Set<Hotkey> {
        var list: Unmanaged<CFArray>?
        guard CopySymbolicHotKeys(&list) == noErr, let entries = list?.takeRetainedValue() as? [[String: Any]] else { return [] }
        // Fn E opens emoji and Fn D starts dictation, but macOS leaves them out of its list.
        let unlisted: [Hotkey] = [Hotkey(modifiers: [.fn], key: 14), Hotkey(modifiers: [.fn], key: 2)]
        return Set(unlisted + entries.compactMap { entry in
            guard entry[kHISymbolicHotKeyEnabled as String] as? Bool == true, let code = entry[kHISymbolicHotKeyCode as String] as? Int,
                  let flags = entry[kHISymbolicHotKeyModifiers as String] as? Int, let key = UInt16(exactly: code) else { return nil }
            let modifiers = Set(carbon.filter { flags & $0.1 != 0 }.map(\.0))
            return Hotkey(modifiers: keysWithFnFlag.contains(key) ? modifiers.subtracting([.fn]) : modifiers, key: key)
        })
    }

    /// What "Press 🌐 key to" in System Settings does. Anything but Do Nothing gets in the way of Fn as a hotkey.
    static var globeKeyDoesSomething: Bool {
        CFPreferencesAppSynchronize("com.apple.HIToolbox" as CFString)
        return CFPreferencesCopyAppValue("AppleFnUsageType" as CFString, "com.apple.HIToolbox" as CFString) as? Int != 0
    }

    var label: String { label(keyName: key.map(Self.keyName) ?? "") }

    private static func keyName(_ code: UInt16) -> String {
        let names: [UInt16: String] = [
            49: "Space", 36: "Return", 48: "Tab", 51: "Delete", 117: "Forward Delete", 76: "Enter", 123: "←", 124: "→", 125: "↓", 126: "↑",
            115: "Home", 119: "End", 116: "Page Up", 121: "Page Down", 122: "F1", 120: "F2", 99: "F3", 118: "F4", 96: "F5", 97: "F6", 98: "F7", 100: "F8",
            101: "F9", 109: "F10", 103: "F11", 111: "F12", 105: "F13", 107: "F14", 113: "F15", 106: "F16", 64: "F17", 79: "F18", 80: "F19", 90: "F20",
        ]
        if let name = names[code] { return name }
        // The letter printed on the key depends on the keyboard layout.
        guard let layout = TISCopyCurrentASCIICapableKeyboardLayoutInputSource()?.takeRetainedValue(),
              let pointer = TISGetInputSourceProperty(layout, kTISPropertyUnicodeKeyLayoutData) else { return "Key \(code)" }
        let data = Unmanaged<CFData>.fromOpaque(pointer).takeUnretainedValue() as Data
        var dead: UInt32 = 0, length = 0
        var characters = [UniChar](repeating: 0, count: 4)
        let status = data.withUnsafeBytes {
            UCKeyTranslate($0.bindMemory(to: UCKeyboardLayout.self).baseAddress!, code, UInt16(kUCKeyActionDisplay), 0, UInt32(LMGetKbdType()),
                           OptionBits(kUCKeyTranslateNoDeadKeysMask), &dead, characters.count, &length, &characters)
        }
        let text = String(utf16CodeUnits: characters, count: length).trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        return status == noErr && !text.isEmpty ? text : "Key \(code)"
    }
}
