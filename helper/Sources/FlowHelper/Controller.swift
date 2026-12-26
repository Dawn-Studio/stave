import AppKit
import AVFoundation
import FlowCore

/// Hotkey -> recording on disk -> transcript event. The app decides what text to insert and sends it back.
final class Controller {
    private struct Session { let id: String; let url: URL; let pid: pid_t?; let app: String; let bundleId: String }

    private let recorder = Recorder()
    private let transcriber = Transcriber()
    private let hotkey = HotkeyMonitor()
    private var machine = HotkeyMachine()
    private var session: Session?
    private var recordingsDirectory = FileManager.default.temporaryDirectory
    private var microphoneUID: String?
    private var modelPath: String?

    private var liveWords = false
    private var previewTask: Task<Void, Never>?

    private let meeting = MeetingRecorder()
    private var meetingJob: Task<Void, Never>?

    // Transcriptions run one at a time, in order.
    private var lastJob: Task<Void, Never>?
    private let tail: TimeInterval = 0.12

    func start() {
        recorder.onLevel = { IPC.send("level", ["value": $0]) }
        recorder.onDeviceChange = { IPC.send("notice", ["message": "Microphone changed to \($0)"]) }
        hotkey.onDown = { [unowned self] in apply(machine.keyDown(at: $0)) }
        hotkey.onUp = { [unowned self] in
            apply(machine.keyUp(at: $0))
            DispatchQueue.main.asyncAfter(deadline: .now() + machine.doubleTapWindow + 0.01) { [self] in
                apply(machine.tapTimeout(at: now))
            }
        }
        hotkey.onOtherKey = { [unowned self] in apply(machine.otherKeyDown()) }
        hotkey.onEscape = { [unowned self] in apply(machine.escape()) }
        hotkey.onPaste = { [unowned self] in
            // It can begin with the keys of a hotkey. Then it was a shortcut, not a dictation.
            apply(machine.otherKeyDown())
            IPC.send("pasteLast")
        }
        hotkey.start()
        IPC.listen(handler: { [unowned self] in handle($0) }, onClose: { [unowned self] in
            // The app quit or crashed. The recording so far is already on disk.
            hotkey.captureEscape(false)
            meeting.stop { [self] in recorder.stop(tail: 0) { _ in exit(0) } }
        })
        IPC.send("started")
        sendStatus()
    }

    private var now: TimeInterval { ProcessInfo.processInfo.systemUptime }

    private func apply(_ action: HotkeyMachine.Action?) {
        switch action {
        case .start: begin()
        case .finish: finish()
        case .cancel: cancel()
        case .handsFree: IPC.send("state", ["state": "handsFree"])
        case nil: break
        }
    }

    // MARK: Recording

    private func begin() {
        let front = NSWorkspace.shared.frontmostApplication
        let id = UUID().uuidString
        let session = Session(
            id: id, url: recordingsDirectory.appendingPathComponent("\(id).wav"), pid: front?.processIdentifier,
            app: front?.localizedName ?? "", bundleId: front?.bundleIdentifier ?? "")
        do {
            try recorder.start(url: session.url, preferredUID: microphoneUID)
        } catch {
            machine.reset()
            fail(error.localizedDescription)
            return
        }
        self.session = session
        hotkey.captureEscape(true)
        IPC.send("state", ["state": "recording", "id": id, "app": session.app, "bundleId": session.bundleId])
        if liveWords { startPreview() }
    }

    /// Reads the open part of the recording a few times a second and reports the words so far.
    private func startPreview() {
        previewTask?.cancel()
        previewTask = Task { [recorder, transcriber] in
            var reader = LiveReader(transcriber: transcriber)
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(350))
                let start = reader.preview.windowStart
                let samples = await withCheckedContinuation { next in recorder.samples(from: start) { next.resume(returning: $0) } }
                guard !Task.isCancelled, await reader.step(samples), !Task.isCancelled else { continue }
                IPC.send("live", ["text": reader.preview.text, "tentative": reader.preview.tentativeWords])
            }
        }
    }

    private func cancel() {
        hotkey.captureEscape(false)
        previewTask?.cancel()
        guard let session else { return }
        self.session = nil
        recorder.stop(tail: 0) { _ in try? FileManager.default.removeItem(at: session.url) }
        IPC.send("state", ["state": "idle", "id": session.id])
    }

    /// An accidental press: no message, no history, no file.
    private func discard(_ id: String, _ url: URL) {
        try? FileManager.default.removeItem(at: url)
        IPC.send("state", ["state": "idle", "id": id])
    }

    private func finish() {
        hotkey.captureEscape(false)
        previewTask?.cancel()
        guard let session else { return }
        self.session = nil
        let releasedAt = now
        recorder.stop(tail: tail) { [self] recording in
            guard !AudioLevel.isAccident(recording.samples) else { return discard(session.id, session.url) }
            IPC.send("state", ["state": "transcribing", "id": session.id])
            let seconds = Double(recording.samples.count) / Double(WavWriter.sampleRate)
            var fields: [String: Any] = [
                "id": session.id, "path": session.url.path, "app": session.app, "bundleId": session.bundleId,
                "seconds": seconds, "device": recording.device, "releasedAt": releasedAt,
            ]
            if let pid = session.pid { fields["pid"] = Int(pid) }
            if let delay = recording.startDelayMs { fields["startDelayMs"] = delay }
            transcribe(recording.samples, fields: fields)
        }
    }

    private func transcribe(_ samples: [Float], fields: [String: Any]) {
        let previous = lastJob
        lastJob = Task { [self] in
            await previous?.value
            var fields = fields
            switch AudioLevel.verdict(samples) {
            case .digitalSilence:
                fields["outcome"] = "microphoneSilent"
            case .quiet:
                fields["outcome"] = "noSpeech"
            case .speech:
                do {
                    let output = try await transcriber.transcribe(samples)
                    if output.text.isEmpty, fields["retry"] == nil, samples.count < AudioLevel.shortRecording,
                       let id = fields["id"] as? String, let path = fields["path"] as? String {
                        return discard(id, URL(fileURLWithPath: path))
                    }
                    fields["outcome"] = output.text.isEmpty ? "noSpeech" : "ok"
                    fields["text"] = output.text
                    fields["transcribeMs"] = output.milliseconds
                } catch {
                    fields["outcome"] = "failed"
                    fields["message"] = error.localizedDescription
                }
            }
            IPC.send("transcript", fields)
        }
    }

    private func processMeeting(_ id: String, folder: URL, speakerModel: String?) {
        let previous = meetingJob
        meetingJob = Task(priority: .utility) { [transcriber] in
            await previous?.value
            do {
                let result = try await MeetingProcessor.run(
                    folder: folder, transcriber: transcriber, speakerModel: speakerModel.map { URL(fileURLWithPath: $0) }
                ) { IPC.send("meeting", ["id": id, "state": "progress", "value": $0]) }
                IPC.send("meeting", ["id": id, "state": "ready", "lines": result.lines, "seconds": result.seconds,
                                     "warning": result.warning as Any? ?? NSNull()])
            } catch {
                IPC.send("meeting", ["id": id, "state": "failed", "message": error.localizedDescription])
            }
        }
    }

    private func fail(_ message: String) { IPC.send("error", ["message": message]) }

    // MARK: Commands

    private func handle(_ command: [String: Any]) {
        switch command["cmd"] as? String {
        case "configure": configure(command)
        case "toggle":
            if machine.isRecording {
                machine.reset()
                finish()
            } else {
                machine.startedExternally()
                begin()
                if session != nil { IPC.send("state", ["state": "handsFree"]) }
            }
        case "cancel":
            machine.reset()
            cancel()
        case "insert":
            guard let text = command["text"] as? String else { return }
            let result = Inserter.insert(text, expectedPid: (command["pid"] as? Int).map(pid_t.init))
            var fields: [String: Any] = ["id": command["id"] as? String ?? "", "result": result.rawValue]
            if let releasedAt = command["releasedAt"] as? Double { fields["totalMs"] = (now - releasedAt) * 1000 }
            IPC.send("inserted", fields)
        case "retry":
            guard let id = command["id"] as? String, let path = command["path"] as? String else { return }
            do {
                let samples = try WavWriter.readSamples(url: URL(fileURLWithPath: path))
                transcribe(samples, fields: [
                    "id": id, "path": path, "retry": true, "seconds": Double(samples.count) / 16_000,
                ])
            } catch {
                IPC.send("transcript", ["id": id, "retry": true, "outcome": "failed",
                                        "message": "The recording could not be read"])
            }
        case "meetingStart":
            guard let id = command["id"] as? String, let folder = command["folder"] as? String, meeting.id == nil else { return }
            do {
                let warning = try meeting.start(id: id, folder: URL(fileURLWithPath: folder), microphoneUID: microphoneUID)
                IPC.send("meeting", ["id": id, "state": "recording", "warning": warning as Any? ?? NSNull()])
            } catch {
                IPC.send("meeting", ["id": id, "state": "startFailed", "message": error.localizedDescription])
            }
        case "meetingStop":
            guard let id = meeting.id else { return }
            meeting.stop { IPC.send("meeting", ["id": id, "state": "stopped"]) }
        case "meetingProcess":
            guard let id = command["id"] as? String, let folder = command["folder"] as? String else { return }
            processMeeting(id, folder: URL(fileURLWithPath: folder), speakerModel: command["speakerModel"] as? String)
        case "chooseHotkey": chooseHotkey(for: (command["use"] as? String).flatMap(Hotkey.Use.init) ?? .dictate)
        case "stopChoosingHotkey": hotkey.stopChoosing()
        case "status": sendStatus()
        case "requestPermission": requestPermission(command["name"] as? String)
        default: IPC.log("unknown command")
        }
    }

    private func configure(_ command: [String: Any]) {
        if let path = command["recordingsDir"] as? String { recordingsDirectory = URL(fileURLWithPath: path) }
        if let values = command["hotkeys"] as? [[String: Any]] {
            func read(_ value: [String: Any]) -> Hotkey? { Hotkey(names: value["modifiers"] as? [String] ?? [], key: value["key"] as? Int) }
            let next = values.compactMap(read), paste = (command["pasteHotkey"] as? [String: Any]).flatMap(read)
            if next != hotkey.hotkeys || paste != hotkey.paste, let refused = hotkey.use(next, paste: paste).first { fail("macOS did not accept the hotkey \(refused.label)") }
        }
        if let value = command["tapStarts"] as? Bool { machine.tapStarts = value }
        if command.keys.contains("microphone") { microphoneUID = command["microphone"] as? String }
        if let value = command["liveWords"] as? Bool { liveWords = value }
        let vocabulary = command["vocabulary"] as? [String]
        let path = command["model"] as? String
        let reload = path != nil && path != modelPath
        if reload { modelPath = path }
        Task { [transcriber] in
            if let vocabulary { await transcriber.setVocabulary(vocabulary) }
            guard reload, let path else { return }
            IPC.send("model", ["state": "loading"])
            do {
                try await transcriber.load(directory: URL(fileURLWithPath: path))
                IPC.send("model", ["state": "ready"])
            } catch {
                IPC.send("model", ["state": "failed", "message": error.localizedDescription])
            }
        }
    }

    private func chooseHotkey(for use: Hotkey.Use) {
        guard !machine.isRecording else { return IPC.send("hotkey", ["state": "cancelled"]) }
        hotkey.choose(for: use) { outcome in
            switch outcome {
            case .progress(let keys): IPC.send("hotkey", ["state": "progress", "text": keys])
            case .rejected(let why): IPC.send("hotkey", ["state": "rejected", "text": why])
            case .cancelled: IPC.send("hotkey", ["state": "cancelled"])
            case .done(let chosen):
                IPC.send("hotkey", ["state": "done", "hotkey": [
                    "modifiers": chosen.modifiers.map(\.rawValue).sorted(), "key": chosen.key.map { Int($0) } as Any? ?? NSNull(), "label": chosen.label,
                ] as [String: Any]])
            }
        }
    }

    // MARK: Permissions

    private func sendStatus() {
        let microphone: String
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized: microphone = "granted"
        case .notDetermined: microphone = "unknown"
        default: microphone = "denied"
        }
        IPC.send("status", [
            "microphone": microphone,
            "insertion": Inserter.canPostEvents ? "granted" : "denied",
            "systemAudio": SystemAudio.permission().rawValue,
            "devices": AudioDevices.inputs().map { ["uid": $0.uid, "name": $0.name, "bluetooth": $0.isBluetooth] },
            "globeKeyBusy": Hotkey.globeKeyDoesSomething,
            "activeDevice": AudioDevices.resolve(preferredUID: microphoneUID)?.name ?? "",
        ])
    }

    private func requestPermission(_ name: String?) {
        switch name {
        case "microphone":
            AVCaptureDevice.requestAccess(for: .audio) { _ in DispatchQueue.main.async { self.sendStatus() } }
        case "systemAudio":
            SystemAudio.requestPermission { DispatchQueue.main.async { self.sendStatus() } }
        case "insertion":
            _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue(): true] as CFDictionary)
            CGRequestPostEventAccess()
            sendStatus()
        default: break
        }
    }
}
