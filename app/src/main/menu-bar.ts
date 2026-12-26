import { app, Menu, nativeImage, Tray } from "electron"
import { clock } from "@shared/format"
import type { Meetings } from "./meetings"

/** The item in the menu bar. A meeting that is being recorded is always visible there. */
export class MenuBar {
  private readonly tray = new Tray(nativeImage.createFromNamedImage("NSTouchBarAudioInputTemplate").resize({ height: 18 }))
  private timer: NodeJS.Timeout | undefined
  private recording = false

  constructor(
    private readonly meetings: Meetings,
    private readonly actions: { open: () => void; pasteLast: () => void; pasteLabel: () => string; showLog: () => void },
  ) {
    this.tray.setToolTip("Own Flow")
    this.showMenu()
  }

  showMenu() {
    const { meetings, actions } = this
    this.tray.setContextMenu(Menu.buildFromTemplate([
      { label: "Open Own Flow", click: actions.open },
      meetings.current
        ? { label: "Stop recording the meeting", click: () => meetings.stop() }
        : { label: "Record a meeting", click: () => { meetings.start(); actions.open() } },
      { label: `Paste last dictation  ${actions.pasteLabel()}`, click: actions.pasteLast },
      { type: "separator" },
      { label: "Show log", click: actions.showLog },
      { label: "Quit", click: () => app.quit() },
    ]))
  }

  showRecording() {
    const recording = this.meetings.current !== null
    if (recording === this.recording) return
    this.recording = recording
    clearInterval(this.timer)
    if (recording) this.timer = setInterval(() => this.showTime(), 1000)
    this.showTime()
    this.showMenu()
  }

  private showTime() {
    const { current } = this.meetings
    this.tray.setTitle(current ? ` ${clock((Date.now() - current.startedAt) / 1000)}` : "", { fontType: "monospacedDigit" })
  }
}
