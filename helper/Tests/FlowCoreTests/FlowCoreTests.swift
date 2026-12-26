import XCTest
@testable import FlowCore

final class HotkeyMachineTests: XCTestCase {
    func testHoldStartsAndFinishes() {
        var m = HotkeyMachine()
        XCTAssertEqual(m.keyDown(at: 0), .start)
        XCTAssertTrue(m.isRecording)
        XCTAssertEqual(m.keyUp(at: 2), .finish)
        XCTAssertFalse(m.isRecording)
    }

    func testSingleTapIsDiscardedAfterWindow() {
        var m = HotkeyMachine()
        XCTAssertEqual(m.keyDown(at: 0), .start)
        XCTAssertNil(m.keyUp(at: 0.1))
        XCTAssertNil(m.tapTimeout(at: 0.2))
        XCTAssertEqual(m.tapTimeout(at: 0.5), .cancel)
        XCTAssertEqual(m.keyDown(at: 1), .start)
    }

    func testDoubleTapIsHandsFreeUntilNextPress() {
        var m = HotkeyMachine()
        _ = m.keyDown(at: 0); _ = m.keyUp(at: 0.1)
        XCTAssertEqual(m.keyDown(at: 0.2), .handsFree)
        XCTAssertNil(m.keyUp(at: 0.3))
        XCTAssertNil(m.tapTimeout(at: 5))
        XCTAssertNil(m.otherKeyDown(), "typing must not stop hands-free")
        XCTAssertEqual(m.keyDown(at: 9), .finish)
        XCTAssertNil(m.keyUp(at: 9.1))
        XCTAssertEqual(m.keyDown(at: 10), .start)
    }

    func testTapStartsAndNextPressFinishes() {
        var m = HotkeyMachine(); m.tapStarts = true
        XCTAssertEqual(m.keyDown(at: 0), .start)
        XCTAssertEqual(m.keyUp(at: 0.3), .handsFree)
        XCTAssertNil(m.tapTimeout(at: 5))
        XCTAssertNil(m.otherKeyDown(), "typing must not stop it")
        XCTAssertEqual(m.keyDown(at: 6), .finish)
        XCTAssertNil(m.keyUp(at: 6.1))
        XCTAssertEqual(m.keyDown(at: 7), .start)
        XCTAssertEqual(m.keyUp(at: 9), .finish, "holding still works")
        _ = m.keyDown(at: 10)
        XCTAssertEqual(m.otherKeyDown(), .cancel, "a shortcut is not a tap")
        XCTAssertNil(m.keyUp(at: 10.1))
        _ = m.keyDown(at: 11); _ = m.keyUp(at: 11.1)
        XCTAssertEqual(m.escape(), .cancel)
    }

    func testShortcutUseCancels() {
        var m = HotkeyMachine()
        _ = m.keyDown(at: 0)
        XCTAssertEqual(m.otherKeyDown(), .cancel)
        XCTAssertNil(m.keyUp(at: 1), "release after a cancel must not finish")
        XCTAssertEqual(m.keyDown(at: 2), .start)
    }

    func testEscapeCancelsEverywhere() {
        var held = HotkeyMachine(); _ = held.keyDown(at: 0)
        XCTAssertEqual(held.escape(), .cancel)
        XCTAssertNil(held.keyUp(at: 1))
        var free = HotkeyMachine(); free.startedExternally()
        XCTAssertEqual(free.escape(), .cancel)
        XCTAssertNil(free.escape())
    }
}

final class HotkeyTests: XCTestCase {
    func testLeftAndRightAreToldApart() {
        XCTAssertEqual(Modifier.pressed(rawFlags: 0x80140), [.rightOption])
        XCTAssertEqual(Modifier.pressed(rawFlags: 0x80120), [.leftOption])
        XCTAssertEqual(Modifier.pressed(rawFlags: 0x800100), [.fn])
        XCTAssertEqual(Modifier.pressed(rawFlags: 0x100), [])
        XCTAssertEqual(Modifier.pressed(rawFlags: 0xC0000), [.leftControl, .leftOption], "no side given")
    }

    func testOneModifier() {
        var t = ModifierTracker(hotkeys: [Hotkey(modifiers: [.rightOption])])
        XCTAssertNil(t.update([.leftOption]))
        XCTAssertNil(t.update([]))
        XCTAssertEqual(t.update([.rightOption]), .down)
        XCTAssertEqual(t.update([.rightOption, .leftShift]), .other)
        XCTAssertNil(t.update([.rightOption]))
        XCTAssertEqual(t.update([]), .up)
        _ = t.update([.leftControl])
        XCTAssertNil(t.update([.leftControl, .rightOption]), "part of another shortcut")
        XCTAssertNil(t.update([.rightOption]), "letting go of the other key is not a press")
    }

    func testModifiersTogetherWorkOnEitherSide() {
        var t = ModifierTracker(hotkeys: [Hotkey(modifiers: [.control, .option])])
        XCTAssertNil(t.update([.leftControl]))
        XCTAssertEqual(t.update([.leftControl, .rightOption]), .down)
        XCTAssertEqual(t.update([.leftControl]), .up)
    }

    func testSeveralHotkeys() {
        var t = ModifierTracker(hotkeys: [Hotkey(modifiers: [.rightOption]), Hotkey(modifiers: [.fn, .shift])])
        XCTAssertEqual(t.update([.rightOption]), .down)
        XCTAssertEqual(t.update([]), .up)
        XCTAssertNil(t.update([.fn]))
        XCTAssertEqual(t.update([.fn, .leftShift]), .down)
        XCTAssertEqual(t.update([.fn]), .up)
        XCTAssertNil(t.update([]))
        XCTAssertNil(t.update([.rightShift]))
        XCTAssertEqual(t.update([.rightShift, .fn]), .down, "either order, either Shift")
        XCTAssertEqual(t.update([]), .up)
    }

    func testOneHotkeyInsideAnotherIsOnePress() {
        var t = ModifierTracker(hotkeys: [Hotkey(modifiers: [.fn]), Hotkey(modifiers: [.fn, .shift])])
        XCTAssertEqual(t.update([.fn]), .down)
        XCTAssertNil(t.update([.fn, .leftShift]))
        XCTAssertEqual(t.update([.fn]), .up)
        XCTAssertNil(t.update([]))
        _ = t.update([.fn])
        XCTAssertEqual(t.update([.fn, .leftCommand]), .other)
    }

    func testChoosingWithFn() {
        var c = HotkeyCapture { $0.problem(hotkeys: [Hotkey(modifiers: [.rightOption])]) }
        XCTAssertEqual(c.modifiers([.fn]), .progress("Fn"))
        XCTAssertEqual(c.modifiers([.fn, .leftShift]), .progress("Fn ⇧"))
        _ = c.modifiers([.fn])
        XCTAssertEqual(c.modifiers([]), .done(Hotkey(modifiers: [.fn, .shift])))
        XCTAssertEqual(c.key(49, [.fn]), .done(Hotkey(modifiers: [.fn], key: 49)))
        _ = c.modifiers([])
        XCTAssertEqual(c.key(123, [.fn, .leftOption]), .done(Hotkey(modifiers: [.option], key: 123)), "arrows carry the Fn flag themselves")
        _ = c.modifiers([])
        _ = c.modifiers([.rightOption])
        guard case .rejected = c.modifiers([]) else { return XCTFail("chosen already") }
    }

    func testPasteShortcutAndHotkeysStayApart() {
        let hotkeys = [Hotkey(modifiers: [.option], key: 49)], paste = Hotkey(modifiers: [.control, .option], key: 9)
        XCTAssertNotNil(paste.problem(hotkeys: hotkeys, paste: paste), "pastes already")
        XCTAssertNil(paste.problem(for: .paste, hotkeys: hotkeys, paste: paste), "choosing the same one again")
        XCTAssertNotNil(hotkeys[0].problem(for: .paste, hotkeys: hotkeys, paste: paste), "dictates already")
        XCTAssertNotNil(Hotkey(modifiers: [.control, .option]).problem(for: .paste), "only modifiers")
        XCTAssertNotNil(Hotkey(modifiers: [.command], key: 9).problem(for: .paste), "normal paste")
        XCTAssertNil(Hotkey(modifiers: [.fn], key: 9).problem(for: .paste, hotkeys: hotkeys, paste: paste))
    }

    func testChoosing() {
        var c = HotkeyCapture { $0.problem(paste: Hotkey(modifiers: [.control, .option], key: 9)) }
        XCTAssertEqual(c.modifiers([.rightCommand]), .progress("⌘"))
        XCTAssertEqual(c.modifiers([]), .done(Hotkey(modifiers: [.rightCommand])))
        _ = c.modifiers([.leftControl]); _ = c.modifiers([.leftControl, .leftOption]); _ = c.modifiers([.leftOption])
        XCTAssertEqual(c.modifiers([]), .done(Hotkey(modifiers: [.control, .option])))
        _ = c.modifiers([.leftOption])
        XCTAssertEqual(c.key(49, [.leftOption]), .done(Hotkey(modifiers: [.option], key: 49)))
        XCTAssertNil(c.modifiers([]))
        _ = c.modifiers([.leftControl]); _ = c.modifiers([.leftControl, .leftOption])
        guard case .rejected = c.key(9, [.leftControl, .leftOption]) else { return XCTFail("⌃⌥V is taken") }
        XCTAssertNil(c.modifiers([.leftOption]), "letting go after a refused shortcut chooses nothing")
        XCTAssertNil(c.modifiers([]))
        _ = c.modifiers([.fn])
        XCTAssertEqual(c.key(96, [.fn]), .done(Hotkey(modifiers: [], key: 96)))
        XCTAssertEqual(c.key(53, []), .cancelled)
    }

    func testHotkeysThatWouldGetInTheWayAreRefused() {
        let spotlight = Hotkey(modifiers: [.command, .option], key: 49)
        for bad in [Hotkey(modifiers: [], key: 2), Hotkey(modifiers: [.shift], key: 2), Hotkey(modifiers: [.command], key: 8),
                    Hotkey(modifiers: [.leftCommand]), Hotkey(modifiers: [.rightShift]), spotlight] {
            XCTAssertNotNil(bad.problem(usedByMacOS: [spotlight]), "\(bad)")
        }
        for good in [Hotkey(modifiers: [.option], key: 49), Hotkey(modifiers: [.command, .shift], key: 2), Hotkey(modifiers: [], key: 96), Hotkey(modifiers: [.fn])] {
            XCTAssertNil(good.problem(usedByMacOS: [spotlight]), "\(good)")
        }
    }

    func testLabels() {
        XCTAssertEqual(Hotkey(modifiers: [.rightOption]).label(keyName: ""), "Right Option ⌥")
        XCTAssertEqual(Hotkey(modifiers: [.option, .control]).label(keyName: ""), "⌃⌥")
        XCTAssertEqual(Hotkey(modifiers: [.shift, .command], key: 2).label(keyName: "D"), "⇧⌘ D")
        XCTAssertEqual(Hotkey(modifiers: [.shift, .fn]).label(keyName: ""), "Fn ⇧")
        XCTAssertEqual(Hotkey(modifiers: [.fn], key: 49).label(keyName: "Space"), "Fn Space")
        XCTAssertEqual(Hotkey(modifiers: [], key: 96).label(keyName: "F5"), "F5")
        XCTAssertNil(Hotkey(names: ["nonsense"], key: nil))
    }
}

final class WavTests: XCTestCase {
    private func temporaryURL() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".wav")
    }

    func testRoundTrip() throws {
        let url = temporaryURL(); defer { try? FileManager.default.removeItem(at: url) }
        let writer = try WavWriter(url: url)
        let samples: [Int16] = [0, 16384, -16384, 32767, -32768]
        try samples.withUnsafeBufferPointer { try writer.append($0) }
        try writer.close()
        XCTAssertEqual(try WavWriter.readSamples(url: url), samples.map { Float($0) / 32768 })
    }

    func testAudioSurvivesWithoutClose() throws {
        let url = temporaryURL(); defer { try? FileManager.default.removeItem(at: url) }
        let writer = try WavWriter(url: url)
        let chunk = [Int16](repeating: 100, count: 480)
        for _ in 0..<50 { try chunk.withUnsafeBufferPointer { try writer.append($0) } }
        // No close(), as after a crash.
        XCTAssertEqual(try WavWriter.readSamples(url: url).count, 480 * 50)
        withExtendedLifetime(writer) {}
    }
}

final class AudioLevelTests: XCTestCase {
    func testVerdicts() {
        XCTAssertEqual(AudioLevel.verdict([Float](repeating: 0, count: 16000)), .digitalSilence)
        XCTAssertEqual(AudioLevel.verdict((0..<16000).map { $0 % 2 == 0 ? 0.0002 : -0.0002 }), .quiet)
        XCTAssertEqual(AudioLevel.verdict((0..<16000).map { sin(Float($0) * 0.1) * 0.1 }), .speech)
    }

    func testAccidentalPressesAreNotTranscribed() {
        func tone(_ seconds: Double) -> [Float] { (0..<Int(seconds * 16_000)).map { sin(Float($0) * 0.1) * 0.1 } }
        func quiet(_ seconds: Double) -> [Float] { (0..<Int(seconds * 16_000)).map { $0 % 2 == 0 ? 0.0002 : -0.0002 } }
        XCTAssertTrue(AudioLevel.isAccident([]))
        XCTAssertTrue(AudioLevel.isAccident(tone(0.3)), "a click of the key is loud but holds no word")
        XCTAssertTrue(AudioLevel.isAccident(quiet(1.5)))
        XCTAssertFalse(AudioLevel.isAccident(tone(0.6)), "a quick yes")
        XCTAssertFalse(AudioLevel.isAccident(quiet(3)), "long and silent is worth a message")
    }
}

final class TypingPlanTests: XCTestCase {
    func testChunksRebuildTheText() throws {
        let text = "Refactor the auth hook 👩‍💻 и проверь тесты, please."
        let chunks = try XCTUnwrap(TypingPlan.chunks(for: text))
        XCTAssertEqual(String(decoding: chunks.flatMap { $0 }, as: UTF16.self), text)
        XCTAssertTrue(chunks.allSatisfy { $0.count > 1 })
    }

    func testUnsafeTextIsNotTyped() {
        XCTAssertNil(TypingPlan.chunks(for: "one\ntwo"))
        XCTAssertNil(TypingPlan.chunks(for: "a"))
        XCTAssertNil(TypingPlan.chunks(for: "a\tb"))
        XCTAssertNil(TypingPlan.chunks(for: String(repeating: "a", count: 2001)))
    }

    func testBrowserMatching() {
        XCTAssertTrue(TypingPlan.isChromiumBrowser("net.imput.helium"))
        XCTAssertTrue(TypingPlan.isChromiumBrowser("com.google.Chrome.canary"))
        XCTAssertFalse(TypingPlan.isChromiumBrowser("com.anthropic.claudefordesktop"))
    }
}
