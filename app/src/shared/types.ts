export const THEMES = ["dawn", "modern-minimal", "vercel", "graphite", "claude", "t3-chat", "cosmic-night"] as const
export const MAX_HOTKEYS = 20
export const MODELS = ["ribbon-1", "parakeet-ultra"] as const

/** Chosen by pressing it in Settings. The helper decides what is allowed and what it is called. */
export interface Hotkey {
  /** Names such as rightOption for a key on one side, or option for either side. */
  modifiers: string[]
  /** macOS key code, or null when the hotkey is only modifier keys. */
  key: number | null
  label: string
}
export type HotkeyUse = "dictate" | "paste"
export type HotkeyChoice =
  | { state: "progress" | "rejected"; text: string }
  | { state: "done"; hotkey: Hotkey }
  | { state: "cancelled" }

export interface Settings {
  /** Each one starts a dictation. Never empty. */
  hotkeys: Hotkey[]
  /** Pastes the last dictation. Always has a normal key. */
  pasteHotkey: Hotkey
  /** press: once to start, again to stop, and holding works too. hold: only while held, double-tap for hands-free. */
  activation: "press" | "hold"
  /** Device UID, or null to choose automatically. */
  microphone: string | null
  model: (typeof MODELS)[number]
  removeFillers: boolean
  trailingSpace: boolean
  /** Show the words above the pill while speaking. */
  liveWords: boolean
  /** A short sound when recording starts and stops. */
  sounds: boolean
  /** Pause Spotify and Apple Music while dictating. */
  pauseMusic: boolean
  /** Send the transcript to Claude for notes as soon as a meeting is transcribed. */
  autoNotes: boolean
  /** What Claude may search through the MCP server. Checked on every call. */
  claudeMeetings: boolean
  claudeDictations: boolean
  /** Days to keep audio. 0 keeps it forever. Text is always kept. */
  audioDays: number
  theme: (typeof THEMES)[number]
  appearance: "system" | "light" | "dark"
  openAtLogin: boolean
}

export const DEFAULT_SETTINGS: Settings = {
  hotkeys: [{ modifiers: ["rightOption"], key: null, label: "Right Option ⌥" }],
  pasteHotkey: { modifiers: ["control", "option"], key: 9, label: "⌃⌥ V" },
  activation: "press",
  microphone: null,
  model: "ribbon-1",
  removeFillers: true,
  trailingSpace: true,
  liveWords: true,
  sounds: false,
  pauseMusic: true,
  autoNotes: true,
  claudeMeetings: true,
  claudeDictations: true,
  audioDays: 30,
  theme: "dawn",
  appearance: "system",
  openAtLogin: false,
}

export type InsertResult = "typed" | "pasted" | "unread" | "interrupted" | "copied" | "targetChanged"
/** cancelled: stopped with Esc after more than a few seconds. Kept for a day. */
export type Outcome = "ok" | "noSpeech" | "microphoneSilent" | "failed" | "cancelled"

export interface Dictation {
  id: string
  createdAt: number
  outcome: Outcome
  /** Exactly what the speech model produced. */
  raw: string
  /** After filler removal and dictionary. */
  text: string
  message: string | null
  app: string | null
  seconds: number
  device: string | null
  hasAudio: boolean
  transcribeMs: number | null
  totalMs: number | null
  result: InsertResult | null
}

export interface DictionaryEntry {
  id: number
  /** How it should be written. */
  write: string
  /** Optional: what the model hears instead, replaced word for word. */
  heard: string | null
}

/** recording -> processing -> ready. A failed meeting keeps its audio and can be tried again. */
export type MeetingState = "recording" | "processing" | "ready" | "failed"

export interface TranscriptLine { speaker: string; start: number; end: number; text: string }
export interface NotePoint { text: string; lines: number[] }
interface NextStep extends NotePoint { owner: string; due: string }
export interface MeetingNotes {
  title: string
  summary: string
  topics: { heading: string; points: NotePoint[] }[]
  decisions: NotePoint[]
  nextSteps: NextStep[]
  questions: NotePoint[]
}

export interface Meeting {
  id: string
  title: string
  startedAt: number
  seconds: number
  state: MeetingState
  /** What went wrong, or what is missing. */
  message: string | null
  notesState: "none" | "writing" | "ready" | "failed"
  notesMessage: string | null
  myNotes: string
  /** Names given to "me", "1", "2"... */
  speakers: Record<string, string>
  /** Send this one to Claude for notes when it is transcribed. */
  autoNotes: boolean
}
/** With the words that were found when the search matched the notes or the transcript, and for the transcript the line where that part begins. */
export interface FoundMeeting extends Meeting { match: string | null; line: number | null }
export type MeetingChange = Partial<Pick<Meeting, "title" | "myNotes" | "speakers" | "autoNotes">>
export interface MeetingDetail extends Meeting { lines: TranscriptLine[]; notes: MeetingNotes | null; hasAudio: boolean }
export interface MeetingLevel { mic: number; system: number }

export interface Stats { words: number; count: number; medianMs: number | null }

interface InputDevice { uid: string; name: string }

export interface HelperStatus {
  running: boolean
  model: "loading" | "ready" | "failed" | "missing"
  modelMessage: string | null
  microphone: "granted" | "denied" | "unknown"
  insertion: "granted" | "denied"
  systemAudio: "granted" | "denied" | "unknown"
  devices: InputDevice[]
  activeDevice: string
  /** macOS opens emoji or does something else when Fn / Globe is pressed. */
  globeKeyBusy: boolean
}

export type PillState =
  | { kind: "hidden" }
  /** note: something to know that must not hide the recording. */
  | { kind: "recording"; handsFree: boolean; note?: string }
  /** loading: the speech model is still starting. */
  | { kind: "transcribing"; loading: boolean }
  | { kind: "message"; text: string; tone: "info" | "error" }

export interface FlowApi {
  getSettings(): Promise<Settings>
  onSettings(listener: (settings: Settings) => void): () => void
  updateSettings(change: Partial<Settings>): Promise<Settings>
  getStatus(): Promise<HelperStatus>
  requestPermission(name: "microphone" | "insertion" | "systemAudio"): Promise<void>
  /** Tries the speech model again after it failed or was not there. */
  reloadModel(): Promise<void>
  /** In the Finder. */
  showLog(): Promise<void>
  listDictations(query: string, limit: number): Promise<Dictation[]>
  getStats(): Promise<Stats>
  copy(text: string): Promise<void>
  retry(id: string): Promise<void>
  removeDictation(id: string): Promise<void>
  listDictionary(): Promise<DictionaryEntry[]>
  addDictionary(write: string, heard: string | null): Promise<DictionaryEntry[]>
  removeDictionary(id: number): Promise<DictionaryEntry[]>
  /** The next keys pressed become a hotkey; onHotkeyChoice tells how it goes. */
  chooseHotkey(use: HotkeyUse): Promise<void>
  stopChoosingHotkey(): Promise<void>
  onHotkeyChoice(listener: (choice: HotkeyChoice) => void): () => void
  startMeeting(): Promise<void>
  stopMeeting(): Promise<void>
  /** The one being recorded is always in the list. */
  listMeetings(query: string): Promise<FoundMeeting[]>
  getMeeting(id: string): Promise<MeetingDetail | null>
  updateMeeting(id: string, change: MeetingChange): Promise<void>
  correctLine(id: string, line: number, text: string): Promise<void>
  /** point: its place in notePoints, or null for the summary. */
  correctNote(id: string, point: number | null, text: string): Promise<void>
  transcribeMeeting(id: string): Promise<void>
  writeNotes(id: string): Promise<void>
  copyNotes(id: string): Promise<void>
  showMeeting(id: string): Promise<void>
  removeMeeting(id: string): Promise<void>
  onMeetings(listener: () => void): () => void
  onMeetingLevel(listener: (level: MeetingLevel) => void): () => void
  onMeetingProgress(listener: (progress: { id: string; value: number }) => void): () => void
  onLive(listener: (words: { text: string; tentative: number }) => void): () => void
  onStatus(listener: (status: HelperStatus) => void): () => void
  onDictationsChanged(listener: () => void): () => void
  onPill(listener: (state: PillState) => void): () => void
  onLevel(listener: (level: number) => void): () => void
  /** The menu asks for a page. */
  onPage(listener: (page: "settings") => void): () => void
}

/** The part of the API that windows ask for, as opposed to what they are told. */
export type Requests = Omit<FlowApi, `on${string}`>
