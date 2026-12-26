import Foundation

public enum Modifier: String, CaseIterable, Sendable {
    case leftControl, rightControl, leftOption, rightOption, leftShift, rightShift, leftCommand, rightCommand, fn
    /// Either side. Used in combinations.
    case control, option, shift, command

    public var kind: Modifier {
        switch self {
        case .leftControl, .rightControl: return .control
        case .leftOption, .rightOption: return .option
        case .leftShift, .rightShift: return .shift
        case .leftCommand, .rightCommand: return .command
        default: return self
        }
    }
    var symbol: String {
        switch kind {
        case .control: return "⌃"
        case .option: return "⌥"
        case .shift: return "⇧"
        case .command: return "⌘"
        default: return "Fn"
        }
    }
    var name: String {
        switch self {
        case .leftControl: return "Left Control"
        case .rightControl: return "Right Control"
        case .leftOption: return "Left Option"
        case .rightOption: return "Right Option"
        case .leftShift: return "Left Shift"
        case .rightShift: return "Right Shift"
        case .leftCommand: return "Left Command"
        case .rightCommand: return "Right Command"
        default: return "Fn / Globe"
        }
    }
    static let order: [Modifier] = [.fn, .control, .option, .shift, .command]

    /// The modifier keys that are down, left and right apart, from the raw flags of an event.
    public static func pressed(rawFlags: UInt) -> Set<Modifier> {
        let bits: [(UInt, Modifier)] = [
            (0x1, .leftControl), (0x2000, .rightControl), (0x20, .leftOption), (0x40, .rightOption), (0x2, .leftShift), (0x4, .rightShift),
            (0x8, .leftCommand), (0x10, .rightCommand), (0x800000, .fn),
        ]
        var pressed = Set(bits.filter { rawFlags & $0.0 != 0 }.map(\.1))
        // Keyboard tools can leave out the side.
        let general: [(UInt, Modifier)] = [(0x40000, .leftControl), (0x80000, .leftOption), (0x20000, .leftShift), (0x100000, .leftCommand)]
        for (bit, modifier) in general where rawFlags & bit != 0 && !pressed.contains(where: { $0.kind == modifier.kind }) { pressed.insert(modifier) }
        return pressed
    }
    static func symbols(_ modifiers: Set<Modifier>) -> String {
        let kinds = Set(modifiers.map(\.kind))
        let signs = order.filter { $0 != .fn && kinds.contains($0) }.map(\.symbol).joined()
        return [kinds.contains(.fn) ? "Fn" : "", signs].filter { !$0.isEmpty }.joined(separator: " ")
    }
}

/// One modifier key (left or right), several modifiers together, or a normal key with modifiers.
public struct Hotkey: Equatable {
    public let modifiers: Set<Modifier>
    /// macOS key code, or nil when the hotkey is only modifiers.
    public let key: UInt16?

    public init(modifiers: Set<Modifier>, key: UInt16? = nil) { self.modifiers = modifiers; self.key = key }
    public init?(names: [String], key: Int?) {
        let modifiers = names.compactMap(Modifier.init(rawValue:))
        guard modifiers.count == names.count, !modifiers.isEmpty || key != nil else { return nil }
        self.init(modifiers: Set(modifiers), key: key.flatMap(UInt16.init(exactly:)))
    }

    public static let functionKeys: Set<UInt16> = [122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111, 105, 107, 113, 106, 64, 79, 80, 90]

    /// F1 to F20, arrows, Home, End, Page Up, Page Down, Forward Delete and Help carry the Fn flag by themselves, so whether
    /// Fn was held cannot be told.
    public static let keysWithFnFlag = functionKeys.union([114, 115, 116, 117, 119, 121, 123, 124, 125, 126])

    public func label(keyName: String) -> String {
        guard key == nil else { return [Modifier.symbols(modifiers), keyName].filter { !$0.isEmpty }.joined(separator: " ") }
        if modifiers.count == 1, let only = modifiers.first { return only == .fn ? only.name : "\(only.name) \(only.symbol)" }
        if modifiers.contains(where: { $0.kind != $0 }) { return modifiers.map(\.name).sorted().joined(separator: " + ") }
        return Modifier.symbols(modifiers)
    }

    /// What pressing it does.
    public enum Use: String { case dictate, paste }

    /// Why this cannot be chosen, or nil when it can.
    public func problem(for use: Use = .dictate, hotkeys: [Hotkey] = [], paste: Hotkey? = nil, usedByMacOS: Set<Hotkey> = []) -> String? {
        if hotkeys.contains(self) { return use == .paste ? "This starts a dictation already. Try another one" : "This is one of your hotkeys already" }
        if use == .dictate, self == paste { return "This pastes the last dictation. Try another one" }
        guard let key else {
            // It would paste in the middle of every longer shortcut that begins with the same keys.
            if use == .paste { return "Add a normal key, such as V" }
            if modifiers.count == 1, let only = modifiers.first, [.leftShift, .rightShift, .leftCommand].contains(only) {
                return "\(only.name) is pressed too often while typing. Try another key"
            }
            return nil
        }
        if usedByMacOS.contains(self) { return "macOS uses \(Modifier.symbols(modifiers).isEmpty ? "this key" : "this shortcut") already. Try another one" }
        if Self.functionKeys.contains(key) || !modifiers.isDisjoint(with: [.control, .option, .fn]) || modifiers.isSuperset(of: [.command, .shift]) { return nil }
        return modifiers.contains(.command) ? "Other apps use ⌘ with this key. Add Fn, ⌃, ⌥ or ⇧" : "You need this key for typing. Add Fn, ⌃ or ⌥"
    }

    /// Exactly these modifiers, nothing more.
    func matches(_ pressed: Set<Modifier>) -> Bool {
        isGeneric ? Set(pressed.map(\.kind)) == modifiers : pressed == modifiers
    }
    func isContained(in pressed: Set<Modifier>) -> Bool {
        isGeneric ? Set(pressed.map(\.kind)).isSuperset(of: modifiers) : pressed.isSuperset(of: modifiers)
    }
    private var isGeneric: Bool { modifiers.contains { $0.kind == $0 && $0 != .fn } }
}
extension Hotkey: Hashable {}

/// Follows the hotkeys that are made only of modifier keys.
public struct ModifierTracker {
    public enum Event: Equatable { case down, up, other }
    public var hotkeys: [Hotkey] { didSet { active = nil } }
    private var pressed: Set<Modifier> = []
    private var active: Hotkey?
    public var isDown: Bool { active != nil }

    public init(hotkeys: [Hotkey]) { self.hotkeys = hotkeys }

    public mutating func update(_ now: Set<Modifier>) -> Event? {
        let before = pressed
        pressed = now
        // Letting go of another modifier must not look like pressing a hotkey.
        let match = now.isStrictSuperset(of: before) ? hotkeys.first { $0.key == nil && $0.matches(now) } : nil
        if let active {
            // Also catches a release that was missed, for example behind a password prompt.
            if !active.isContained(in: now) { self.active = nil; return .up }
            // Fn on the way to Fn ⇧, when both are hotkeys: still the same press.
            if let match { self.active = match; return nil }
            return now.isStrictSuperset(of: before) ? .other : nil
        }
        active = match
        return match == nil ? nil : .down
    }
}

/// Listens to key presses until they make a usable hotkey.
public struct HotkeyCapture {
    public enum Outcome: Equatable { case progress(String), done(Hotkey), rejected(String), cancelled }
    private let problem: (Hotkey) -> String?
    private var most: Set<Modifier> = []
    /// After a normal key, the modifiers still held are leftovers until all are up.
    private var waitingForRelease = false

    public init(problem: @escaping (Hotkey) -> String? = { $0.problem() }) { self.problem = problem }

    /// The modifiers that are down changed. Letting go of all of them chooses the ones that were down together.
    public mutating func modifiers(_ pressed: Set<Modifier>) -> Outcome? {
        if waitingForRelease {
            waitingForRelease = !pressed.isEmpty
            return nil
        }
        if pressed.count > most.count { most = pressed }
        guard pressed.isEmpty else { return .progress(Modifier.symbols(pressed)) }
        guard !most.isEmpty else { return nil }
        let kinds = Set(most.map(\.kind))
        // One key keeps its side. Together, either side will do, unless it was left and right of the same key.
        let hotkey = Hotkey(modifiers: most.count > 1 && kinds.count == most.count ? kinds : most)
        return finish(hotkey)
    }

    public mutating func key(_ code: UInt16, _ pressed: Set<Modifier>) -> Outcome {
        let kinds = Set(pressed.map(\.kind)).subtracting(Hotkey.keysWithFnFlag.contains(code) ? [.fn] : [])
        waitingForRelease = !pressed.isEmpty
        if code == 53 {
            most = []
            return kinds.isEmpty ? .cancelled : .rejected("Esc cancels a dictation. Try another key")
        }
        return finish(Hotkey(modifiers: kinds, key: code))
    }

    private mutating func finish(_ hotkey: Hotkey) -> Outcome {
        most = []
        return problem(hotkey).map(Outcome.rejected) ?? .done(hotkey)
    }
}
