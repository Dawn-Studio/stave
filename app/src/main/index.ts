import { createReadStream, existsSync, statSync } from "node:fs"
import { join } from "node:path"
import { Readable } from "node:stream"
import { app, BrowserWindow, clipboard, ipcMain, Menu, nativeImage, nativeTheme, protocol, session, shell, systemPreferences, Tray } from "electron"
import type { FlowApi, Settings } from "@shared/types"
import { Flow } from "./flow"
import { Helper } from "./helper"
import { Meetings } from "./meetings"
import { Music } from "./music"
import { clock } from "./notes"
import { Store } from "./store"
import { createMainWindow, Pill } from "./windows"

const support = join(app.getPath("appData"), "own-flow")
// Lets a test run use its own database without touching the real one.
const dataDir = process.env.OWN_FLOW_DATA ?? support
app.setPath("userData", dataDir)
protocol.registerSchemesAsPrivileged([{ scheme: "flow-audio", privileges: { stream: true, supportFetchAPI: true, corsEnabled: true } }])

if (!app.requestSingleInstanceLock()) app.quit()
else void app.whenReady().then(main)

function main() {
  const store = new Store(dataDir)
  const helper = new Helper(app.isPackaged
    ? join(process.resourcesPath, "FlowHelper")
    : join(app.getAppPath(), "../helper/.build/release/FlowHelper"))
  const flow = new Flow(store, helper, join(support, "models"), new Music())
  const meetings = new Meetings(store, helper, join(dataDir, "meetings"), join(support, "models/nemotron-3-diarization"))

  session.defaultSession.setPermissionRequestHandler((_contents, _permission, decide) => decide(false))
  protocol.handle("flow-audio", async (request) => {
    const id = new URL(request.url).hostname.toUpperCase()
    if (!/^[0-9A-F-]{36}$/.test(id)) return new Response(null, { status: 404 })
    const [path, type] = existsSync(meetings.audio(id)) ? [meetings.audio(id), "audio/mp4"] : [store.audioPath(id), "audio/wav"]
    if (!existsSync(path)) return new Response(null, { status: 404 })
    // Ranges let the player jump inside an hour-long meeting.
    const size = statSync(path).size
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get("range") ?? "")
    const start = Math.min(Number(range?.[1] ?? 0), size - 1)
    const end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1
    return new Response(Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream, {
      status: range ? 206 : 200,
      headers: {
        "content-type": type, "accept-ranges": "bytes", "content-length": String(end - start + 1), "access-control-allow-origin": "*",
        ...(range ? { "content-range": `bytes ${start}-${end}/${size}` } : {}),
      },
    })
  })

  // Windows

  let window: BrowserWindow | null = null
  let quitting = false
  const pill = new Pill()
  const send = (channel: string, value?: unknown) => { if (window && !window.isDestroyed()) window.webContents.send(channel, value) }
  const openWindow = () => {
    void app.dock?.show()
    if (!window) {
      window = createMainWindow()
      window.on("ready-to-show", () => { window?.show(); window?.focus() })
      window.on("focus", () => helper.send({ cmd: "status" }))
      // Elsewhere the keyboard must work as usual.
      window.on("blur", () => { helper.send({ cmd: "stopChoosingHotkey" }); send("hotkeyChoice", { state: "cancelled" }) })
      window.on("close", (event) => {
        if (quitting) return
        event.preventDefault()
        window?.hide()
        app.dock?.hide()
      })
    } else {
      window.show()
      window.focus()
    }
  }

  const tray = new Tray(nativeImage.createFromNamedImage("NSTouchBarAudioInputTemplate").resize({ height: 18 }))
  tray.setToolTip("Own Flow")
  const showTrayMenu = () => tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Open Own Flow", click: openWindow },
    meetings.current
      ? { label: "Stop recording the meeting", click: () => meetings.stop() }
      : { label: "Record a meeting", click: () => { meetings.start(); openWindow() } },
    { label: `Paste last dictation  ${store.getSettings().pasteHotkey.label}`, click: () => flow.pasteLast() },
    { type: "separator" },
    { label: "Quit", click: () => app.quit() },
  ]))
  // A running recording is always visible in the menu bar.
  const showRecordingTime = () => tray.setTitle(meetings.current ? ` ${clock((Date.now() - meetings.current.startedAt) / 1000)}` : "", { fontType: "monospacedDigit" })
  let recordingTimer: NodeJS.Timeout | undefined
  let wasRecording: boolean | undefined
  const showRecording = () => {
    const recording = meetings.current !== null
    if (recording === wasRecording) return
    wasRecording = recording
    clearInterval(recordingTimer)
    if (recording) recordingTimer = setInterval(showRecordingTime, 1000)
    showRecordingTime()
    showTrayMenu()
  }
  showRecording()

  // Events to the windows

  flow.on("pill", (state) => pill.show(state))
  flow.on("level", (value) => pill.level(value))
  flow.on("status", (status) => send("status", status))
  flow.on("dictations", () => send("dictations"))
  flow.on("hotkey", (choice) => send("hotkeyChoice", choice))
  flow.on("live", (words) => pill.send("live", words))
  meetings.on("changed", () => { showRecording(); send("meetings") })
  meetings.on("progress", (progress) => send("meetingProgress", progress))
  meetings.on("message", (text) => pill.show({ kind: "message", tone: "error", text }))
  helper.on("event", (event) => { if (event.event === "meetingLevel") send("meetingLevel", { mic: event.mic, system: event.system }) })

  const applySettings = (settings: Settings) => {
    nativeTheme.themeSource = settings.appearance
    if (app.isPackaged && app.getLoginItemSettings().openAtLogin !== settings.openAtLogin) {
      app.setLoginItemSettings({ openAtLogin: settings.openAtLogin })
    }
    showTrayMenu()
    send("settings", settings)
    pill.send("settings", settings)
  }

  // Requests from the windows

  type Requests = Omit<FlowApi, "onHotkeyChoice" | "onMeetings" | "onMeetingLevel" | "onMeetingProgress" | "onLive" | "onStatus" | "onDictationsChanged" | "onPill" | "onLevel" | "onSettings">
  const requests: Requests = {
    getSettings: async () => store.getSettings(),
    updateSettings: async (change) => {
      const settings = flow.updateSettings(change)
      applySettings(settings)
      return settings
    },
    getStatus: async () => flow.status,
    requestPermission: async (name) => {
      if (name === "microphone" && systemPreferences.getMediaAccessStatus("microphone") === "not-determined") {
        await systemPreferences.askForMediaAccess("microphone")
      } else {
        if (name !== "microphone") helper.send({ cmd: "requestPermission", name })
        // macOS shows its own question the first time; the settings page is for changing the answer.
        if (name === "systemAudio" && flow.status.systemAudio === "unknown") return
        const pane = { microphone: "Privacy_Microphone", insertion: "Privacy_Accessibility", systemAudio: "Privacy_AudioCapture" }[name]
        await shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane}`)
      }
      helper.send({ cmd: "status" })
    },
    listDictations: async (query, limit) => store.list(query, Math.min(limit, 1000)),
    getStats: async () => store.stats(),
    copy: async (text) => clipboard.writeText(text),
    retry: async (id) => flow.retry(id),
    removeDictation: async (id) => { store.remove(id); send("dictations") },
    listDictionary: async () => store.dictionary(),
    addDictionary: async (write, heard) => { store.addDictionary(write, heard); flow.configure(); return store.dictionary() },
    removeDictionary: async (id) => { store.removeDictionary(id); flow.configure(); return store.dictionary() },
    chooseHotkey: async (use) => { helper.send({ cmd: "chooseHotkey", use }) },
    stopChoosingHotkey: async () => { helper.send({ cmd: "stopChoosingHotkey" }) },
    toggleRecording: async () => { helper.send({ cmd: "toggle" }) },
    startMeeting: async () => meetings.start(),
    stopMeeting: async () => meetings.stop(),
    listMeetings: async (query) => store.meetings(query),
    getMeeting: async (id) => meetings.detail(id),
    updateMeeting: async (id, change) => meetings.update(id, change),
    transcribeMeeting: async (id) => meetings.transcribe(id),
    writeNotes: async (id) => { void meetings.writeNotes(id) },
    copyNotes: async (id) => clipboard.writeText(meetings.markdown(id)),
    showMeeting: async (id) => { if (store.meeting(id)) await shell.openPath(meetings.folder(id)) },
    removeMeeting: async (id) => meetings.remove(id),
  }
  for (const [name, handler] of Object.entries(requests)) {
    ipcMain.handle(name, (_event, ...args) => (handler as (...args: unknown[]) => unknown)(...args))
  }

  // Life cycle

  applySettings(store.getSettings())
  helper.start()
  // Permission changes are not announced, so look while something is missing.
  setInterval(() => {
    const { running, insertion, microphone, systemAudio } = flow.status
    if (running && [insertion, microphone, systemAudio].some((permission) => permission !== "granted")) helper.send({ cmd: "status" })
  }, 2000)
  const expire = () => {
    const { audioDays } = store.getSettings()
    if (store.expireAudio(audioDays)) send("dictations")
    meetings.expireAudio(audioDays)
  }
  expire()
  setInterval(expire, 6 * 3_600_000)

  app.on("second-instance", openWindow)
  app.on("activate", openWindow)
  app.on("window-all-closed", () => {})
  app.on("before-quit", () => { quitting = true })
  app.on("will-quit", () => { helper.stop(); store.close() })
  if (app.getLoginItemSettings().wasOpenedAtLogin) app.dock?.hide()
  else openWindow()
}
