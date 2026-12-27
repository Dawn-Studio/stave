import { existsSync, mkdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, protocol, session, shell, systemPreferences } from "electron"
import type { DictionaryEntry, Requests, Settings } from "@shared/types"
import { answer } from "./answer"
import { applicationMenu } from "./application-menu"
import { audioResponse } from "./audio-response"
import { Flow } from "./flow"
import { Helper } from "./helper"
import { log, openLog, reason } from "./log"
import { Meetings } from "./meetings"
import { MenuBar } from "./menu-bar"
import { Music } from "./music"
import { PAGES, pageResponse } from "./pages"
import { isId } from "./schemas"
import { Store } from "./store"
import { createMainWindow, Pill } from "./windows"

const support = join(app.getPath("appData"), "stave")
// Lets a test run use its own database without touching the real one.
const dataDir = process.env.STAVE_DATA ?? support
app.setPath("userData", dataDir)
protocol.registerSchemesAsPrivileged([
  { scheme: PAGES, privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: "flow-audio", privileges: { stream: true, supportFetchAPI: true, corsEnabled: true } },
])

// This app may use the microphone and type into other apps. A debugging port would lend that to any program.
const debugging = ["remote-debugging-port", "remote-debugging-pipe"].some((name) => app.commandLine.hasSwitch(name))
const { testable = false } = JSON.parse(readFileSync(join(app.getAppPath(), "package.json"), "utf8")) as { testable?: boolean }

if (app.isPackaged && debugging && !testable) app.exit(1)
else if (!app.requestSingleInstanceLock()) app.quit()
else void app.whenReady().then(main).catch((error: unknown) => {
  log(`the app could not start: ${reason(error)}`)
  dialog.showErrorBox("Stave could not start", reason(error))
  app.exit(1)
})

function main() {
  const logFile = join(dataDir, "stave.log")
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  openLog(logFile)
  process.on("uncaughtException", (error) => log(`unexpected: ${error.stack}`))
  process.on("unhandledRejection", (error) => log(`unexpected: ${error instanceof Error ? error.stack : String(error)}`))
  log(`started ${app.getVersion()} on macOS ${process.getSystemVersion()}`)

  const store = new Store(dataDir)
  const helper = new Helper(app.isPackaged
    ? join(process.resourcesPath, "FlowHelper")
    : join(app.getAppPath(), "../helper/.build/release/FlowHelper"))
  const flow = new Flow(store, helper, join(support, "models"), new Music())
  const meetings = new Meetings(store, helper, join(dataDir, "meetings"), join(support, "models/nemotron-3-diarization"))

  session.defaultSession.setPermissionRequestHandler((_contents, _permission, decide) => decide(false))
  protocol.handle(PAGES, ({ url }) => pageResponse(join(import.meta.dirname, "../renderer"), url))
  protocol.handle("flow-audio", async (request) => {
    const id = new URL(request.url).hostname.toUpperCase()
    if (!isId(id)) return new Response(null, { status: 404 })
    const [path, type] = existsSync(meetings.audio(id)) ? [meetings.audio(id), "audio/mp4"] : [store.audioPath(id), "audio/wav"]
    if (!existsSync(path)) return new Response(null, { status: 404 })
    return audioResponse(path, type, request.headers.get("range"))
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

  Menu.setApplicationMenu(applicationMenu({ openPage: (page) => { openWindow(); send("page", page) }, development: !app.isPackaged }))
  const showLog = () => shell.showItemInFolder(logFile)
  const menuBar = new MenuBar(meetings, {
    open: openWindow, showLog, pasteLast: () => flow.pasteLast(), pasteLabel: () => store.getSettings().pasteHotkey.label,
  })

  // Events to the windows

  flow.on("pill", (state) => pill.show(state))
  flow.on("level", (value) => pill.level(value))
  flow.on("status", (status) => send("status", status))
  flow.on("dictations", () => send("dictations"))
  flow.on("hotkey", (choice) => send("hotkeyChoice", choice))
  flow.on("live", (words) => pill.send("live", words))
  meetings.on("changed", () => { menuBar.showRecording(); send("meetings") })
  meetings.on("progress", (progress) => send("meetingProgress", progress))
  meetings.on("message", (text) => { log(`meeting: ${text}`); flow.notify(text, "error") })
  helper.on("event", (event) => { if (event.event === "meetingLevel") send("meetingLevel", { mic: event.mic, system: event.system }) })

  const applySettings = (settings: Settings) => {
    nativeTheme.themeSource = settings.appearance
    if (app.isPackaged && app.getLoginItemSettings().openAtLogin !== settings.openAtLogin) {
      app.setLoginItemSettings({ openAtLogin: settings.openAtLogin })
    }
    menuBar.showMenu()
    send("settings", settings)
    pill.send("settings", settings)
  }

  // Requests from the windows

  // What was deleted should not stay in the copy, and the copy should know your latest choices.
  let backupTimer: NodeJS.Timeout | undefined
  const backUpSoon = () => {
    clearTimeout(backupTimer)
    backupTimer = setTimeout(() => { backupTimer = undefined; if (!store.backup()) backUpSoon() }, 5000)
  }
  const dictionaryChanged = (entry: Pick<DictionaryEntry, "write" | "heard">) => {
    flow.configure()
    backUpSoon()
    void meetings.refresh(entry)
    return store.dictionary()
  }
  const requests: Requests = {
    getSettings: async () => store.getSettings(),
    updateSettings: async (change) => {
      const settings = flow.updateSettings(change)
      applySettings(settings)
      backUpSoon()
      return settings
    },
    getStatus: async () => flow.status,
    showLog: async () => showLog(),
    reloadModel: async () => flow.configure(),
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
    listDictations: async (query, limit) => store.list(query, limit),
    getStats: async () => store.stats(),
    copy: async (text) => clipboard.writeText(text),
    retry: async (id) => flow.retry(id),
    removeDictation: async (id) => { store.remove(id); backUpSoon(); send("dictations") },
    listDictionary: async () => store.dictionary(),
    addDictionary: async (write, heard) => { store.addDictionary(write, heard); return dictionaryChanged({ write, heard }) },
    removeDictionary: async (id) => {
      const entry = store.dictionary().find((item) => item.id === id)
      store.removeDictionary(id)
      return entry ? dictionaryChanged(entry) : store.dictionary()
    },
    chooseHotkey: async (use) => { helper.send({ cmd: "chooseHotkey", use }) },
    stopChoosingHotkey: async () => { helper.send({ cmd: "stopChoosingHotkey" }) },
    startMeeting: async () => meetings.start(),
    stopMeeting: async () => meetings.stop(),
    listMeetings: async (query) => store.meetings(query),
    getMeeting: async (id) => meetings.detail(id),
    updateMeeting: async (id, change) => meetings.update(id, change),
    correctLine: async (id, line, text) => meetings.correctLine(id, line, text),
    correctNote: async (id, point, text) => meetings.correctNote(id, point, text),
    transcribeMeeting: async (id) => meetings.transcribe(id),
    writeNotes: async (id) => { void meetings.writeNotes(id) },
    copyNotes: async (id) => clipboard.writeText(meetings.markdown(id)),
    showMeeting: async (id) => { if (store.meeting(id)) await shell.openPath(meetings.folder(id)) },
    removeMeeting: async (id) => { meetings.remove(id); backUpSoon() },
  }
  answer(requests, ipcMain, (event) => {
    if (window && event.senderFrame === window.webContents.mainFrame) return "window"
    return pill.owns(event.sender) ? "pill" : null
  })

  // Life cycle

  applySettings(store.getSettings())
  helper.start()
  // Permission changes are not announced, so look while something is missing. Meetings are optional, so the
  // permission for the sound of the Mac only matters while the window shows that it is missing.
  setInterval(() => {
    const { running, insertion, microphone, systemAudio } = flow.status
    const missing = insertion !== "granted" || microphone !== "granted" || (systemAudio !== "granted" && window?.isVisible())
    if (running && missing) helper.send({ cmd: "status" })
  }, 2000)
  const expire = () => {
    const { audioDays } = store.getSettings()
    if (store.expireAudio(audioDays) + store.expireCancelled()) send("dictations")
    meetings.expireAudio(audioDays)
    store.expireDamaged()
    store.backup()
  }
  expire()
  setInterval(expire, 6 * 3_600_000)

  app.on("second-instance", openWindow)
  app.on("activate", openWindow)
  app.on("window-all-closed", () => {})
  app.on("before-quit", (event) => {
    if (meetings.current && dialog.showMessageBoxSync({
      type: "warning", message: "A meeting is being recorded", buttons: ["Keep recording", "Quit"], defaultId: 0, cancelId: 0,
      detail: "What was recorded so far is kept, and becomes text the next time you open Stave.",
    }) === 0) return event.preventDefault()
    quitting = true
  })
  app.on("will-quit", () => {
    helper.stop()
    meetings.close()
    if (backupTimer) store.backup()
    clearTimeout(backupTimer)
    store.close()
  })
  if (store.restored) flow.notify("History was damaged. The last copy was put back", "error")
  if (app.getLoginItemSettings().wasOpenedAtLogin) app.dock?.hide()
  else openWindow()
}
