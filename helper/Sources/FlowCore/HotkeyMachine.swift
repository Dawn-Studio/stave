import Foundation

/// Turns raw key presses into dictation actions.
///
/// - Hold the key: record while held, finish on release.
/// - `tapStarts` on: a short tap starts hands-free, finish on the next press.
/// - `tapStarts` off: a double-tap does that, and a single short tap is discarded.
/// - Esc, or using the key in a shortcut (e.g. Option+E) right after pressing it: discard.
public struct HotkeyMachine {
    public enum Action: Equatable { case start, finish, cancel, handsFree }

    enum State: Equatable {
        case idle
        case held(since: TimeInterval)
        case tapped(at: TimeInterval)
        case handsFree(keyDown: Bool)
        case waitingForRelease
    }

    var state: State = .idle
    public var tapStarts = false
    public let minimumHold: TimeInterval
    /// With `tapStarts`, a press up to this long still counts as a tap.
    public let longestTap: TimeInterval = 0.5
    public let doubleTapWindow: TimeInterval
    /// Another key this soon after the hotkey makes it a shortcut.
    let longestShortcut: TimeInterval = 1

    public init(minimumHold: TimeInterval = 0.25, doubleTapWindow: TimeInterval = 0.35) {
        self.minimumHold = minimumHold
        self.doubleTapWindow = doubleTapWindow
    }

    public var isRecording: Bool {
        switch state {
        case .held, .tapped, .handsFree: return true
        case .idle, .waitingForRelease: return false
        }
    }

    public mutating func keyDown(at now: TimeInterval) -> Action? {
        switch state {
        case .idle:
            state = .held(since: now)
            return .start
        case .tapped:
            state = .handsFree(keyDown: true)
            return .handsFree
        case .handsFree(keyDown: false):
            state = .waitingForRelease
            return .finish
        case .held, .handsFree(keyDown: true), .waitingForRelease:
            return nil
        }
    }

    public mutating func keyUp(at now: TimeInterval) -> Action? {
        switch state {
        case .held(let since):
            if now - since >= (tapStarts ? longestTap : minimumHold) {
                state = .idle
                return .finish
            }
            if tapStarts {
                state = .handsFree(keyDown: false)
                return .handsFree
            }
            state = .tapped(at: now)
            return nil
        case .handsFree(keyDown: true):
            state = .handsFree(keyDown: false)
            return nil
        case .waitingForRelease:
            state = .idle
            return nil
        case .idle, .tapped, .handsFree(keyDown: false):
            return nil
        }
    }

    /// Call after `doubleTapWindow` has passed since a short tap.
    public mutating func tapTimeout(at now: TimeInterval) -> Action? {
        guard case .tapped(let at) = state, now - at >= doubleTapWindow else { return nil }
        state = .idle
        return .cancel
    }

    /// Another key went down. Soon after pressing the hotkey that means a shortcut, not a dictation. Later it is
    /// a slip, and must not throw away what was said.
    public mutating func otherKeyDown(at now: TimeInterval) -> Action? {
        switch state {
        case .held(let since):
            guard now - since < longestShortcut else { return nil }
            state = .waitingForRelease
            return .cancel
        case .tapped:
            state = .idle
            return .cancel
        case .idle, .handsFree, .waitingForRelease:
            return nil
        }
    }

    public mutating func escape() -> Action? {
        switch state {
        case .held, .handsFree(keyDown: true):
            state = .waitingForRelease
            return .cancel
        case .tapped, .handsFree(keyDown: false):
            state = .idle
            return .cancel
        case .idle, .waitingForRelease:
            return nil
        }
    }

    /// The recording ended for another reason: an error, or it reached the longest length.
    public mutating func reset() { state = .idle }
}
