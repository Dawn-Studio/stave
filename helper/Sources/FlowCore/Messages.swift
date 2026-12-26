import Foundation

/// Every message between the app and this helper, one JSON object per line. The app has the same list in
/// `app/src/main/protocol.ts`; `Tests/FlowCoreTests/messages.json` holds an example of each and both sides test it.
public enum Command: Decodable, Equatable {
    case configure(Configuration)
    case insert(Insertion)
    case retry(id: String, path: String)
    case chooseHotkey(Hotkey.Use)
    case requestPermission(Permission)
    case meetingStart(id: String, folder: String, elapsed: Double)
    case meetingProcess(id: String, folder: String, speakerModel: String?)
    case meetingStop, stopChoosingHotkey, status

    public enum Permission: String, Decodable { case insertion, systemAudio }

    public struct Configuration: Decodable, Equatable {
        public let recordingsDir: String
        public let hotkeys: [Hotkey]
        public let pasteHotkey: Hotkey
        public let tapStarts: Bool
        /// Device UID, or nil to choose automatically.
        public let microphone: String?
        public let liveWords: Bool
        public let sounds: Bool
        public let vocabulary: [String]
        /// Folder of the speech model, or nil when it is not there.
        public let model: String?
    }

    public struct Insertion: Decodable, Equatable {
        public let id: String
        public let text: String
        public let pid: Int32?
        public let releasedAt: Double?
    }

    private enum Key: String, CodingKey { case cmd, id, path, use, name, folder, elapsed, speakerModel }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: Key.self)
        func text(_ key: Key) throws -> String { try values.decode(String.self, forKey: key) }
        switch try text(.cmd) {
        case "configure": self = .configure(try Configuration(from: decoder))
        case "insert": self = .insert(try Insertion(from: decoder))
        case "retry": self = .retry(id: try text(.id), path: try text(.path))
        case "chooseHotkey": self = .chooseHotkey(try values.decode(Hotkey.Use.self, forKey: .use))
        case "requestPermission": self = .requestPermission(try values.decode(Permission.self, forKey: .name))
        case "meetingStart": self = .meetingStart(id: try text(.id), folder: try text(.folder), elapsed: try values.decode(Double.self, forKey: .elapsed))
        case "meetingProcess": self = .meetingProcess(id: try text(.id), folder: try text(.folder), speakerModel: try values.decodeIfPresent(String.self, forKey: .speakerModel))
        case "meetingStop": self = .meetingStop
        case "stopChoosingHotkey": self = .stopChoosingHotkey
        case "status": self = .status
        case let other: throw DecodingError.dataCorruptedError(forKey: .cmd, in: values, debugDescription: "unknown command \(other)")
        }
    }
}

extension Hotkey: Decodable {
    private enum Key: String, CodingKey { case modifiers, key }
    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: Key.self)
        guard let hotkey = Hotkey(names: try values.decode([String].self, forKey: .modifiers), key: try values.decodeIfPresent(Int.self, forKey: .key))
        else { throw DecodingError.dataCorruptedError(forKey: .modifiers, in: values, debugDescription: "not a hotkey") }
        self = hotkey
    }
}
extension Hotkey.Use: Decodable {}

public enum Event: Encodable {
    case started, pasteLast
    case status(Status)
    case model(ModelState, message: String? = nil)
    case state(Dictating, id: String? = nil)
    case level(Float)
    case live(text: String, tentative: Int)
    /// Something changed that does not stop the recording.
    case notice(String)
    case error(String)
    case hotkey(HotkeyChoice)
    case transcript(Transcript)
    case inserted(id: String, result: String, totalMs: Double?)
    case meetingLevel(mic: Float, system: Float)
    case meeting(id: String, Meeting)

    public enum ModelState: String, Encodable { case loading, ready, failed }
    public enum Dictating: String, Encodable { case recording, handsFree, transcribing, idle }

    public struct Device: Encodable {
        let uid: String, name: String
        public init(uid: String, name: String) { self.uid = uid; self.name = name }
    }
    public struct Status: Encodable {
        let microphone: String, insertion: String, systemAudio: String
        let devices: [Device], activeDevice: String, globeKeyBusy: Bool
        public init(microphone: String, insertion: String, systemAudio: String, devices: [Device], activeDevice: String, globeKeyBusy: Bool) {
            self.microphone = microphone; self.insertion = insertion; self.systemAudio = systemAudio
            self.devices = devices; self.activeDevice = activeDevice; self.globeKeyBusy = globeKeyBusy
        }
    }
    public enum HotkeyChoice {
        case progress(String), rejected(String), cancelled
        case done(Hotkey, label: String)
    }
    public enum Outcome: String, Encodable { case ok, noSpeech, microphoneSilent, failed, cancelled }
    public struct Transcript: Encodable {
        public let id: String
        public var outcome = Outcome.ok
        public var text: String?
        public var message: String?
        /// Read again from the file, so nothing is inserted.
        public var retry: Bool?
        public var app: String?
        public var pid: Int32?
        public var seconds: Double
        public var device: String?
        public var releasedAt: Double?
        public var transcribeMs: Double?
        public init(id: String, seconds: Double) { self.id = id; self.seconds = seconds }
    }
    public enum Meeting {
        case recording(warning: String?), startFailed(String), stopped
        /// Part of the sound is being lost while the recording goes on.
        case problem(String)
        case progress(Double), ready(lines: Int, seconds: Double, warning: String?), failed(String)
    }

    private enum Key: String, CodingKey {
        case event, state, message, id, value, text, tentative, hotkey, modifiers, key, label, result, totalMs, mic, system, warning, lines, seconds
    }

    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: Key.self)
        func name(_ event: String) throws { try values.encode(event, forKey: .event) }
        func text(_ value: String?, _ key: Key) throws { try values.encodeIfPresent(value, forKey: key) }
        switch self {
        case .started: try name("started")
        case .pasteLast: try name("pasteLast")
        case .status(let status): try name("status"); try status.encode(to: encoder)
        case .model(let state, let message): try name("model"); try values.encode(state, forKey: .state); try text(message, .message)
        case .state(let state, let id): try name("state"); try values.encode(state, forKey: .state); try text(id, .id)
        case .level(let value): try name("level"); try values.encode(value, forKey: .value)
        case .live(let words, let tentative): try name("live"); try text(words, .text); try values.encode(tentative, forKey: .tentative)
        case .notice(let message): try name("notice"); try text(message, .message)
        case .error(let message): try name("error"); try text(message, .message)
        case .transcript(let transcript): try name("transcript"); try transcript.encode(to: encoder)
        case .inserted(let id, let result, let totalMs):
            try name("inserted"); try text(id, .id); try text(result, .result); try values.encodeIfPresent(totalMs, forKey: .totalMs)
        case .meetingLevel(let mic, let system):
            try name("meetingLevel"); try values.encode(mic, forKey: .mic); try values.encode(system, forKey: .system)
        case .hotkey(let choice):
            try name("hotkey")
            switch choice {
            case .progress(let keys): try text("progress", .state); try text(keys, .text)
            case .rejected(let why): try text("rejected", .state); try text(why, .text)
            case .cancelled: try text("cancelled", .state)
            case .done(let hotkey, let label):
                try text("done", .state)
                var chosen = values.nestedContainer(keyedBy: Key.self, forKey: .hotkey)
                try chosen.encode(hotkey.modifiers.map(\.rawValue).sorted(), forKey: .modifiers)
                try chosen.encode(hotkey.key, forKey: .key)
                try chosen.encode(label, forKey: .label)
            }
        case .meeting(let id, let meeting):
            try name("meeting"); try text(id, .id)
            switch meeting {
            case .recording(let warning): try text("recording", .state); try text(warning, .warning)
            case .startFailed(let message): try text("startFailed", .state); try text(message, .message)
            case .problem(let message): try text("problem", .state); try text(message, .message)
            case .stopped: try text("stopped", .state)
            case .progress(let value): try text("progress", .state); try values.encode(value, forKey: .value)
            case .ready(let lines, let seconds, let warning):
                try text("ready", .state); try values.encode(lines, forKey: .lines); try values.encode(seconds, forKey: .seconds); try text(warning, .warning)
            case .failed(let message): try text("failed", .state); try text(message, .message)
            }
        }
    }
}
