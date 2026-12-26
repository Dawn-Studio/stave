import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { EventEmitter } from "node:events"
import { createInterface } from "node:readline"
import type { Hotkey, HotkeyChoice, HotkeyUse, InputDevice, InsertResult, Outcome } from "@shared/types"

export type HelperEvent =
  | { event: "started" }
  | { event: "pasteLast" }
  | { event: "status"; microphone: "granted" | "denied" | "unknown"; insertion: "granted" | "denied"; systemAudio: "granted" | "denied" | "unknown"; devices: InputDevice[]; activeDevice: string; globeKeyBusy: boolean }
  | { event: "model"; state: "loading" | "ready" | "failed"; message?: string }
  | { event: "state"; state: "recording" | "handsFree" | "transcribing" | "idle"; id?: string }
  | { event: "level"; value: number }
  | { event: "notice"; message: string }
  | ({ event: "hotkey" } & HotkeyChoice)
  | { event: "error"; message: string }
  | {
      event: "transcript"; id: string; outcome: Outcome; text?: string; message?: string; retry?: boolean
      app?: string; pid?: number; seconds?: number; device?: string; releasedAt?: number; transcribeMs?: number
    }
  | { event: "live"; text: string; tentative: number }
  | { event: "meetingLevel"; mic: number; system: number }
  | {
      event: "meeting"; id: string; state: "recording" | "startFailed" | "stopped" | "progress" | "ready" | "failed"
      value?: number; lines?: number; seconds?: number; warning?: string | null; message?: string
    }
  | { event: "inserted"; id: string; result: InsertResult; totalMs?: number }

export type HelperCommand =
  | { cmd: "configure"; recordingsDir: string; hotkeys: Hotkey[]; pasteHotkey: Hotkey; tapStarts: boolean; microphone: string | null; liveWords: boolean; vocabulary: string[]; model?: string }
  | { cmd: "insert"; id: string; text: string; pid?: number; releasedAt?: number }
  | { cmd: "chooseHotkey"; use: HotkeyUse }
  | { cmd: "retry"; id: string; path: string }
  | { cmd: "requestPermission"; name: "microphone" | "insertion" | "systemAudio" }
  | { cmd: "meetingStart"; id: string; folder: string }
  | { cmd: "meetingProcess"; id: string; folder: string; speakerModel?: string }
  | { cmd: "toggle" | "cancel" | "stopChoosingHotkey" | "status" | "meetingStop" }

/** Runs the Swift helper and starts it again if it stops. */
export class Helper extends EventEmitter<{ event: [HelperEvent]; exit: [] }> {
  private child: ChildProcessWithoutNullStreams | null = null
  private stopped = false
  private delay = 500
  private restartTimer: NodeJS.Timeout | undefined

  constructor(private readonly path: string) { super() }

  start() {
    const child = spawn(this.path, [], { stdio: "pipe" })
    this.child = child
    const startedAt = Date.now()
    createInterface({ input: child.stdout }).on("line", (line) => {
      if (child !== this.child) return
      try { this.emit("event", JSON.parse(line) as HelperEvent) } catch (error) { console.error("helper event failed", error) }
    })
    child.stderr.on("data", (data: Buffer) => console.error(`[helper] ${data.toString().trimEnd()}`))
    child.stdin.on("error", () => {}) // The exit handler deals with a helper that has gone away.
    child.on("error", (error) => console.error("helper", error.message))
    child.on("close", () => {
      if (child !== this.child) return
      this.child = null
      this.emit("exit")
      if (this.stopped) return
      this.delay = Date.now() - startedAt > 30_000 ? 500 : Math.min(this.delay * 2, 30_000)
      this.restartTimer = setTimeout(() => this.start(), this.delay)
    })
  }

  send(command: HelperCommand): boolean {
    if (!this.child?.stdin.writable) return false
    this.child.stdin.write(`${JSON.stringify(command)}\n`)
    return true
  }

  /** Closing stdin lets the helper finish writing the current recording before it exits. */
  restart() {
    this.delay = 250
    this.child?.stdin.end()
  }

  stop() {
    this.stopped = true
    this.removeAllListeners() // The database is closing too.
    clearTimeout(this.restartTimer)
    this.child?.stdin.end()
  }
}
