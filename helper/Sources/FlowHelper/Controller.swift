import AppKit
import AVFoundation
import FlowCore

/// Hotkey -> recording on disk -> transcript event. The app decides what text to insert and sends it back.
final class Controller {
    private struct Session { let id: String; let url: URL; let pid: pid_t?; let app: String }

    private let recorder = Recorder()
    private let transcriber = Transcriber()
    private let hotkey = HotkeyMonitor()
    private var machine = HotkeyMachine()
    private var session: Session?
    private var recordingsDirectory = FileManager.default.temporaryDirectory
    private var microphoneUID: String?
    private var modelPath: String?
    /// Set as soon as a model is asked for, so that work arriving in the same moment waits for it.
    private var modelLoad: Task<Void, Never>?

    private var liveWords = false
    private var sounds = false
    private var previewTask: Task<Void, Never>?

    private let meeting = MeetingRecorder()
    private var meetingJob: Task<Void, Never>?

    // Transcriptions run one at a time, in order.
    private var lastJob: Task<Void, Never>?
    private let tail: TimeInterval = 0.12
    /// A forgotten hands-free dictation ends here. Its text is still made.
    private let longestDictation: TimeInterval = 30 * 60
    /// A cancelled recording longer than this is kept for a day, in case Esc was a mistake.
    private let worthKeeping: Double = 5

    func start() {
        recorder.onLevel = { IPC.send(.level($0)) }
        recorder.onDeviceChange = { IPC.send(.notice("Microphone changed to \($0)")) }
        // The sound is also in memory, so the text is still made.
        recorder.onFailure = { IPC.send(.notice("\($0). Only the text will be kept")) }
        hotkey.onDown = { [unowned self] in apply(machine.keyDown(at: $0)) }
        hotkey.onUp = { [unowned self] in
            apply(machine.keyUp(at: $0))
            DispatchQueue.main.asyncAfter(deadline: .now() + machine.doubleTapWindow + 0.01) { [self] in
                apply(machine.tapTimeout(at: now))
            }
        }
        hotkey.onOtherKey = { [unowned self] in apply(machine.otherKeyDown(at: $0)) }
        hotkey.onEscape = { [unowned self] in apply(machine.escape()) }
        hotkey.onPaste = { [unowned self] in
            // It can begin with the keys of a hotkey. Then it was a shortcut, not a dictation.
            apply(machine.otherKeyDown(at: now))
            IPC.send(.pasteLast)
        }
        hotkey.start()
        IPC.listen(handler: { [unowned self] in handle($0) }, onClose: { [unowned self] in
            // The app quit or crashed. The recording so far is already on disk.
            hotkey.captureEscape(false)
            meeting.stop { [self] in recorder.stop(tail: 0) { _ in exit(0) } }
        })
        IPC.send(.started)
        sendStatus()
    }

    private var now: TimeInterval { ProcessInfo.processInfo.systemUptime }

    private func apply(_ action: HotkeyMachine.Action?) {
        switch action {
        case .start: begin()
        case .finish: finish()
        case .cancel: cancel()
        case .handsFree: IPC.send(.state(.handsFree))
        case nil: break
        }
    }

    // MARK: Recording

    private func begin() {
        let front = NSWorkspace.shared.frontmostApplication
        let id = UUID().uuidString
        let session = Session(
            id: id, url: recordingsDirectory.appendingPathComponent("\(id).wav"), pid: front?.processIdentifier,
            app: front?.localizedName ?? "")
        do {
            try recorder.start(url: session.url, preferredUID: microphoneUID)
        } catch {
            machine.reset()
            fail(error.localizedDescription)
            return
        }
        self.session = session
        hotkey.captureEscape(true)
        IPC.send(.state(.recording, id: id))
        if sounds { NSSound(named: "Tink")?.play() }
        if liveWords { startPreview() }
        DispatchQueue.main.asyncAfter(deadline: .now() + longestDictation) { [self] in
            guard self.session?.id == id else { return }
            machine.reset()
            finish()
            IPC.send(.notice("Stopped after 30 minutes"))
        }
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
                IPC.send(.live(text: reader.preview.text, tentative: reader.preview.tentativeWords))
            }
        }
    }

    private func cancel() {
        guard let session = endSession() else { return }
        recorder.stop(tail: 0) { [self] recording in
            guard recording.seconds > worthKeeping, AudioLevel.verdict(recording.samples) == .speech else { return discard(session) }
            var transcript = Event.Transcript(id: session.id, seconds: recording.seconds)
            transcript.outcome = .cancelled
            transcript.app = session.app
            transcript.device = recording.device
            IPC.send(.state(.idle, id: session.id))
            IPC.send(.transcript(transcript))
        }
    }

    /// An accidental press: no message, no history, no file.
    private func discard(_ session: Session) {
        try? FileManager.default.removeItem(at: session.url)
        IPC.send(.state(.idle, id: session.id))
    }

    private func endSession() -> Session? {
        hotkey.captureEscape(false)
        previewTask?.cancel()
        defer { session = nil }
        return session
    }

    private func finish() {
        guard let session = endSession() else { return }
        let releasedAt = now
        recorder.stop(tail: tail) { [self] recording in
            guard !AudioLevel.isAccident(recording.samples) else { return discard(session) }
            IPC.send(.state(.transcribing, id: session.id))
            IPC.log(String(format: "recorded %.1f s, microphone open after %.0f ms", recording.seconds, recording.startDelayMs ?? -1))
            var transcript = Event.Transcript(id: session.id, seconds: recording.seconds)
            transcript.app = session.app
            transcript.pid = session.pid
            transcript.device = recording.device
            transcript.releasedAt = releasedAt
            DispatchQueue.main.async { [self] in
                if sounds { NSSound(named: "Pop")?.play() }
                transcribe(recording.samples, transcript) { [self] in discard(session) }
            }
        }
    }

    /// `drop` is called instead of sending a result when a short recording turns out to hold no words.
    private func transcribe(_ samples: [Float], _ transcript: Event.Transcript, drop: (() -> Void)? = nil) {
        let previous = lastJob, load = modelLoad
        lastJob = Task { [self] in
            await previous?.value
            await load?.value
            var transcript = transcript
            switch AudioLevel.verdict(samples) {
            case .digitalSilence: transcript.outcome = .microphoneSilent
            case .quiet: transcript.outcome = .noSpeech
            case .speech:
                do {
                    let output = try await transcriber.transcribe(samples)
                    if output.text.isEmpty, samples.count < AudioLevel.shortRecording, let drop { return drop() }
                    transcript.outcome = output.text.isEmpty ? .noSpeech : .ok
                    transcript.text = output.text
                    transcript.transcribeMs = output.milliseconds
                } catch {
                    transcript.outcome = .failed
                    transcript.message = error.localizedDescription
                }
            }
            IPC.send(.transcript(transcript))
        }
    }

    private func processMeeting(_ id: String, folder: URL, speakerModel: String?) {
        let previous = meetingJob, load = modelLoad
        meetingJob = Task(priority: .utility) { [transcriber] in
            await previous?.value
            await load?.value
            do {
                let result = try await MeetingProcessor.run(
                    folder: folder, transcriber: transcriber, speakerModel: speakerModel.map { URL(fileURLWithPath: $0) }
                ) { IPC.send(.meeting(id: id, .progress($0))) }
                IPC.send(.meeting(id: id, .ready(lines: result.lines, seconds: result.seconds, warning: result.warning)))
            } catch {
                IPC.send(.meeting(id: id, .failed(error.localizedDescription)))
            }
        }
    }

    private func fail(_ message: String) { IPC.send(.error(message)) }

    // MARK: Commands

    private func handle(_ command: Command) {
        switch command {
        case .configure(let configuration): configure(configuration)
        case .insert(let insertion):
            let result = Inserter.insert(insertion.text, expectedPid: insertion.pid)
            IPC.send(.inserted(id: insertion.id, result: result.rawValue, totalMs: insertion.releasedAt.map { (now - $0) * 1000 }))
        case .retry(let id, let path):
            let samples = try? WavWriter.readSamples(url: URL(fileURLWithPath: path))
            var transcript = Event.Transcript(id: id, seconds: Double(samples?.count ?? 0) / 16_000)
            transcript.retry = true
            if let samples { return transcribe(samples, transcript) }
            transcript.outcome = .failed
            transcript.message = "The recording could not be read"
            IPC.send(.transcript(transcript))
        case .meetingStart(let id, let folder, let elapsed):
            guard meeting.id == nil else { return }
            do {
                let warning = try meeting.start(id: id, folder: URL(fileURLWithPath: folder), microphoneUID: microphoneUID, elapsed: elapsed)
                IPC.send(.meeting(id: id, .recording(warning: warning)))
            } catch {
                IPC.send(.meeting(id: id, .startFailed(error.localizedDescription)))
            }
        case .meetingStop:
            guard let id = meeting.id else { return }
            meeting.stop { IPC.send(.meeting(id: id, .stopped)) }
        case .meetingProcess(let id, let folder, let speakerModel):
            processMeeting(id, folder: URL(fileURLWithPath: folder), speakerModel: speakerModel)
        case .chooseHotkey(let use): chooseHotkey(for: use)
        case .stopChoosingHotkey: hotkey.stopChoosing()
        case .status: sendStatus()
        case .requestPermission(let permission): requestPermission(permission)
        }
    }

    private func configure(_ next: Command.Configuration) {
        recordingsDirectory = URL(fileURLWithPath: next.recordingsDir)
        if next.hotkeys != hotkey.hotkeys || next.pasteHotkey != hotkey.paste,
           let refused = hotkey.use(next.hotkeys, paste: next.pasteHotkey).first { fail("macOS did not accept the hotkey \(refused.label)") }
        machine.tapStarts = next.tapStarts
        microphoneUID = next.microphone
        liveWords = next.liveWords
        sounds = next.sounds
        let model = next.model == modelPath ? nil : next.model
        if let model { modelPath = model }
        let job = Task { @MainActor [transcriber] in
            await transcriber.setVocabulary(next.vocabulary)
            guard let model else { return }
            IPC.send(.model(.loading))
            let start = Date()
            do {
                try await transcriber.load(directory: URL(fileURLWithPath: model))
                IPC.log(String(format: "speech model loaded in %.1f s", Date().timeIntervalSince(start)))
                IPC.send(.model(.ready))
            } catch is CancellationError {
                // Another model was chosen in the meantime, and that one reports.
            } catch {
                // Forgotten, so that the next configure tries again.
                if modelPath == model { modelPath = nil }
                IPC.send(.model(.failed, message: error.localizedDescription))
            }
        }
        if model != nil { modelLoad = job }
    }

    private func chooseHotkey(for use: Hotkey.Use) {
        guard !machine.isRecording else { return IPC.send(.hotkey(.cancelled)) }
        hotkey.choose(for: use) { outcome in
            switch outcome {
            case .progress(let keys): IPC.send(.hotkey(.progress(keys)))
            case .rejected(let why): IPC.send(.hotkey(.rejected(why)))
            case .cancelled: IPC.send(.hotkey(.cancelled))
            case .done(let chosen): IPC.send(.hotkey(.done(chosen, label: chosen.label)))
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
        IPC.send(.status(.init(
            microphone: microphone,
            insertion: Inserter.canPostEvents ? "granted" : "denied",
            systemAudio: SystemAudio.permission().rawValue,
            devices: AudioDevices.inputs().map { .init(uid: $0.uid, name: $0.name) },
            activeDevice: AudioDevices.resolve(preferredUID: microphoneUID)?.name ?? "",
            globeKeyBusy: Hotkey.globeKeyDoesSomething)))
    }

    private func requestPermission(_ permission: Command.Permission) {
        switch permission {
        case .systemAudio:
            SystemAudio.requestPermission { DispatchQueue.main.async { self.sendStatus() } }
        case .insertion:
            _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue(): true] as CFDictionary)
            CGRequestPostEventAccess()
            sendStatus()
        }
    }
}
