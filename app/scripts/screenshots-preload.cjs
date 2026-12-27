// A stand-in for the real app: same API, sample data, nothing recorded or pasted.
const { contextBridge, ipcRenderer } = require("electron")
const now = Date.now(), hour = 3_600_000
const base = { outcome: "ok", message: null, device: "Vocaster One USB", hasAudio: true, transcribeMs: 48, result: "pasted" }
const text = (id, ago, app, seconds, totalMs, value, extra) => ({ ...base, id, createdAt: now - ago * hour, app, seconds, totalMs, text: value, raw: value, ...extra })
const items = [
  text("1", 0.1, "T3 Code", 9.4, 212, "Refactor the useAuth hook so it reads the session from TanStack Router context, and add a test for the expired token case.", { raw: "Um, refactor the use auth hook so it reads the session from tanStack router context, and add a test for the expired token case." }),
  text("2", 0.4, "Slack", 4.1, 198, "I'll send the updated design tomorrow morning."),
  text("3", 1.2, "Helium", 0, null, "", { outcome: "failed", message: "The speech model is not loaded", seconds: 31 }),
  text("4", 2, "T3 Code", 72, 405, "Look at the onboarding flow again. First, the email step should never block the user. Second, keep the progress bar but remove the percentage. Third, don't change the database schema without asking me."),
  text("7", 3, "Notes", 12, null, "", { outcome: "cancelled" }),
  text("5", 26, "Notes", 6.2, 190, "Проверь тесты перед тем, как создавать pull request."),
  text("6", 27, "Ghostty", 3.3, 184, "pnpm test --run"),
]
let settings = { hotkeys: [{ modifiers: ["rightOption"], key: null, label: "Right Option ⌥" }, { modifiers: ["fn", "shift"], key: null, label: "Fn ⇧" }], pasteHotkey: { modifiers: ["control", "option"], key: 9, label: "⌃⌥ V" }, activation: "press", microphone: null, model: "ribbon-1", removeFillers: true, trailingSpace: true, liveWords: true, sounds: false, pauseMusic: true, autoNotes: true, claudeMeetings: true, claudeDictations: true, audioDays: 30, theme: "dawn", appearance: "system", openAtLogin: false }
let status = { running: true, model: "ready", modelMessage: null, microphone: "granted", insertion: "granted", systemAudio: "granted", devices: [{ uid: "a", name: "MacBook Pro Microphone" }, { uid: "b", name: "Vocaster One USB" }], globeKeyBusy: true, activeDevice: "MacBook Pro Microphone" }
const words = [{ id: 1, write: "Next.js", heard: null }, { id: 2, write: "TanStack Router", heard: null }, { id: 3, write: "useAuth", heard: "use auth" }]
const meeting = (id, ago, title, seconds, extra) => ({ id, title, startedAt: now - ago * hour, seconds, state: "ready", message: null, notesState: "ready", notesMessage: null, myNotes: "", speakers: { 1: "Daniel", 2: "Priya" }, autoNotes: true, match: null, line: null, ...extra })
let meetings = [meeting("m1", 1, "Onboarding redesign and launch date", 64, { line: 2 }), meeting("m2", 25, "Weekly design review", 2710, { match: "…and the budget for the new icons stays the same until March, Priya asks finance again" }), meeting("m3", 50, "Untitled meeting", 1630, { notesState: "writing" })]
const listeners = {}
const on = (name) => (listener) => { (listeners[name] ??= new Set()).add(listener); return () => listeners[name].delete(listener) }
const emit = (name, value) => listeners[name]?.forEach((listener) => listener(value))
ipcRenderer.on("emit", (_event, name, value) => { if (name === "empty") items.length = 0; if (name === "record") { meetings = [meeting("m0", 0.2, "Untitled meeting", 0, { state: "recording", myNotes: "launch date: 14th?\nwho pays for translation" }), ...meetings]; name = "meetings" } if (name === "status") value = status = { ...status, ...value }; emit(name, value) })
let sample = {}
ipcRenderer.on("sample", (_event, value) => { sample = value })
const api = {
  getSettings: async () => settings, updateSettings: async (change) => { settings = { ...settings, ...change }; emit("settings", settings); return settings },
  getStatus: async () => status, requestPermission: async () => {}, listDictations: async (query) => items.filter((item) => item.text.includes(query)),
  getStats: async () => ({ words: 14208, count: 312, medianMs: 204 }), copy: async () => {}, retry: async () => {}, removeDictation: async () => {},
  listDictionary: async () => words, addDictionary: async () => words, removeDictionary: async () => words, reloadModel: async () => {}, showLog: async () => {}, correctLine: async () => {}, correctNote: async () => {}, chooseHotkey: async () => {}, stopChoosingHotkey: async () => {},
  startMeeting: async () => {}, stopMeeting: async () => {}, listMeetings: async (query) => query ? meetings : meetings.map((item) => ({ ...item, line: null })),
  getMeeting: async (id) => ({ ...meetings.find((item) => item.id === id), ...sample, hasAudio: true }), updateMeeting: async () => {}, transcribeMeeting: async () => {},
  writeNotes: async () => {}, copyNotes: async () => {}, showMeeting: async () => {}, removeMeeting: async () => {},
  onMeetings: on("meetings"), onMeetingLevel: on("meetingLevel"), onMeetingProgress: on("meetingProgress"), onLive: on("live"),
  onStatus: on("status"), onDictationsChanged: on("dictations"), onPill: on("pill"), onLevel: on("level"), onHotkeyChoice: on("hotkeyChoice"), onPage: on("page"), onSettings: on("settings"),
}
// What the page asked for, for the interface tests.
let calls = []
contextBridge.exposeInMainWorld("flow", Object.fromEntries(Object.entries(api).map(([name, run]) =>
  [name, name.startsWith("on") ? run : (...args) => { calls.push([name, ...args]); return run(...args) }])))
contextBridge.exposeInMainWorld("sample", { calls: () => calls, forget: () => { calls = [] } })
