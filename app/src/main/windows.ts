import { join } from "node:path"
import { app, BrowserWindow, nativeTheme, screen, shell } from "electron"
import type { PillState } from "@shared/types"
import { PAGES } from "./pages"

const preload = join(import.meta.dirname, "../preload/index.cjs")

function load(window: BrowserWindow, page: "index" | "pill") {
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url)
    return { action: "deny" }
  })
  window.webContents.on("will-navigate", (event) => event.preventDefault())
  const server = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL
  if (server) void window.loadURL(`${server}/${page}.html`)
  else void window.loadURL(`${PAGES}://${page}/${page}.html`)
}

export function createMainWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 940, height: 660, minWidth: 720, minHeight: 480, show: false,
    // Until the page is drawn, so that opening does not flash.
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#0a0a0a" : "#ffffff",
    titleBarStyle: "hiddenInset", trafficLightPosition: { x: 18, y: 18 },
    webPreferences: { preload },
  })
  load(window, "index")
  return window
}

// Tall enough for the live words above the pill. Clicks go through the empty part.
const PILL = { width: 620, height: 170, bottom: 12 }

export class Pill {
  private readonly window: BrowserWindow
  private hideTimer: NodeJS.Timeout | undefined

  constructor() {
    this.window = new BrowserWindow({
      width: PILL.width, height: PILL.height, show: false, type: "panel", frame: false, transparent: true, hasShadow: false,
      resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
      focusable: false, skipTaskbar: true, alwaysOnTop: true,
      webPreferences: { preload, backgroundThrottling: false },
    })
    this.window.setAlwaysOnTop(true, "screen-saver")
    this.window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    this.window.setIgnoreMouseEvents(true)
    load(this.window, "pill")
  }

  show(state: PillState) {
    clearTimeout(this.hideTimer)
    if (this.window.isDestroyed()) return
    this.window.webContents.send("pill", state)
    if (state.kind === "hidden") {
      this.window.hide()
      return
    }
    if (!this.window.isVisible()) {
      const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
      this.window.setBounds({
        x: Math.round(workArea.x + (workArea.width - PILL.width) / 2),
        y: workArea.y + workArea.height - PILL.height - PILL.bottom,
        width: PILL.width, height: PILL.height,
      })
      this.window.showInactive()
    }
    // Long enough to notice it and read it, and longer for something that went wrong.
    if (state.kind === "message") this.hideTimer = setTimeout(() => this.show({ kind: "hidden" }), Math.max(state.tone === "error" ? 6000 : 3500, 2000 + 60 * state.text.length))
  }

  /** Whether a request comes from this window. */
  owns(contents: Electron.WebContents) { return !this.window.isDestroyed() && contents === this.window.webContents }

  level(value: number) { if (this.window.isVisible()) this.window.webContents.send("level", value) }
  send(channel: string, value: unknown) { this.window.webContents.send(channel, value) }
}
