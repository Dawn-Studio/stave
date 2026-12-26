import { EventEmitter } from "node:events"
import { existsSync } from "node:fs"
import { join } from "node:path"
import type { HelperStatus, HotkeyChoice, PillState, Settings } from "@shared/types"
import type { Helper, HelperEvent } from "./helper"
import type { Music } from "./music"
import type { Store } from "./store"
import { processTranscript } from "./text"

type Transcript = Extract<HelperEvent, { event: "transcript" }>

/** What happens between the helper, the database and the windows. Knows nothing about Electron. */
export class Flow extends EventEmitter<{ pill: [PillState]; level: [number]; status: [HelperStatus]; dictations: []; hotkey: [HotkeyChoice]; live: [{ text: string; tentative: number }] }> {
  status: HelperStatus = {
    running: false, model: "loading", modelMessage: null, microphone: "unknown", insertion: "denied", systemAudio: "unknown", devices: [], activeDevice: "", globeKeyBusy: false,
  }
  /** Recordings the helper is still working on, so they are not mistaken for lost ones. */
  private readonly active = new Set<string>()
  private readonly recovered = new Map<string, number>()
  private recording: string | null = null

  constructor(private readonly store: Store, private readonly helper: Pick<Helper, "send" | "restart" | "on">, private readonly modelsDir: string, private readonly music?: Pick<Music, "pause" | "resume">) {
    super()
    helper.on("event", (event) => this.handle(event))
    helper.on("exit", () => {
      const wasRecording = this.recording !== null
      this.recording = null
      this.music?.resume()
      this.active.clear()
      this.setStatus({ running: false, model: "loading" })
      this.emit("hotkey", { state: "cancelled" })
      this.emit("pill", wasRecording ? { kind: "message", text: "Recording saved, restarting", tone: "error" } : { kind: "hidden" })
    })
  }

  configure() {
    const settings = this.store.getSettings()
    const model = join(this.modelsDir, settings.model)
    const found = existsSync(model)
    if (!found) this.setStatus({ model: "missing", modelMessage: `Not found: ${model}` })
    this.helper.send({
      cmd: "configure",
      recordingsDir: this.store.recordingsDir,
      hotkeys: settings.hotkeys,
      pasteHotkey: settings.pasteHotkey,
      tapStarts: settings.activation === "press",
      microphone: settings.microphone,
      liveWords: settings.liveWords,
      vocabulary: this.store.dictionary().map((entry) => entry.write),
      ...(found ? { model } : {}),
    })
  }

  updateSettings(change: Partial<Settings>): Settings {
    const settings = this.store.updateSettings(change)
    if (["hotkeys", "pasteHotkey", "activation", "microphone", "model", "liveWords"].some((key) => key in change)) {
      this.configure()
      this.helper.send({ cmd: "status" })
    }
    return settings
  }

  retry(id: string) {
    this.active.add(id)
    this.helper.send({ cmd: "retry", id, path: this.store.audioPath(id) })
  }

  pasteLast() {
    const text = this.store.lastText()
    if (text) this.helper.send({ cmd: "insert", id: "", text: this.forInsertion(text) })
    else this.message("Nothing to paste yet")
  }

  private forInsertion(text: string) { return this.store.getSettings().trailingSpace ? `${text} ` : text }

  private setStatus(change: Partial<HelperStatus>) {
    this.status = { ...this.status, ...change }
    this.emit("status", this.status)
  }

  private message(text: string, tone: "info" | "error" = "info") { this.emit("pill", { kind: "message", text, tone }) }

  private handle(event: HelperEvent) {
    switch (event.event) {
      case "started":
        this.setStatus({ running: true })
        this.configure()
        break
      case "status": {
        const { event: _, ...status } = event
        // Key monitors created without permission stay deaf, so start again once it is given.
        if (this.status.running && this.status.insertion === "denied" && status.insertion === "granted" && this.sawDenied) {
          this.sawDenied = false
          this.helper.restart()
        }
        if (status.insertion === "denied") this.sawDenied = true
        this.setStatus(status)
        break
      }
      case "model":
        this.setStatus({ model: event.state, modelMessage: event.message ?? null })
        if (event.state === "ready") this.recover()
        break
      case "state": this.handleState(event.state, event.id); break
      case "level": this.emit("level", event.value); break
      case "live": {
        // Shown the way it will be inserted. Words that may still change are counted from the end.
        const text = processTranscript(event.text, this.store.getSettings(), this.store.dictionary())
        if (this.recording && text) this.emit("live", { text, tentative: event.tentative })
        break
      }
      case "notice": break
      case "pasteLast": this.pasteLast(); break
      case "hotkey": this.emit("hotkey", event); break
      case "error": this.message(event.message, "error"); break
      case "transcript": this.handleTranscript(event); break
      case "inserted": {
        if (event.id) {
          this.store.markInserted(event.id, event.result, event.totalMs ?? null)
          this.emit("dictations")
        }
        const problem = {
          typed: null,
          pasted: null,
          targetChanged: `You switched apps. ${this.store.getSettings().pasteHotkey.label} pastes it here`,
          copied: "Copied. Press ⌘V to paste",
          unread: "Not pasted. The text is on your clipboard",
        }[event.result]
        if (problem) this.message(problem)
        else if (!this.recording) this.emit("pill", { kind: "hidden" })
        break
      }
    }
  }
  private sawDenied = false

  private handleState(state: Extract<HelperEvent, { event: "state" }>["state"], id?: string) {
    if (state === "idle" && id && this.recording && id !== this.recording) {
      this.active.delete(id) // An accidental press was dropped while the next recording already runs.
      return
    }
    if (state === "idle" || state === "transcribing") this.music?.resume()
    if (state === "idle") {
      const ended = id ?? this.recording
      if (ended) this.active.delete(ended)
      this.recording = null
      this.emit("pill", { kind: "hidden" })
    } else if (state === "transcribing") {
      this.recording = null
      this.emit("pill", { kind: "transcribing", loading: this.status.model === "loading" })
    } else {
      if (id) {
        this.recording = id
        if (this.store.getSettings().pauseMusic) this.music?.pause()
        this.active.add(id)
      }
      this.emit("pill", { kind: "recording", handsFree: state === "handsFree" })
    }
  }

  private handleTranscript(event: Transcript) {
    this.active.delete(event.id)
    const raw = event.text ?? ""
    const settings = this.store.getSettings()
    const text = processTranscript(raw, settings, this.store.dictionary())
    // Saved before anything is inserted, so a failed paste never loses the words.
    this.store.saveTranscript({
      id: event.id, outcome: event.outcome, raw, text, message: event.message, app: event.app, device: event.device,
      seconds: event.seconds ?? 0, transcribeMs: event.transcribeMs, createdAt: this.recovered.get(event.id),
    })
    this.recovered.delete(event.id)
    this.emit("dictations")
    if (event.retry) return

    if (event.outcome === "ok" && text) {
      this.helper.send({ cmd: "insert", id: event.id, text: this.forInsertion(text), pid: event.pid, releasedAt: event.releasedAt })
    } else if (event.outcome === "microphoneSilent") {
      this.message(`No sound from ${event.device || "the microphone"}`, "error")
    } else if (event.outcome === "failed") {
      this.message(event.message?.startsWith("Your disk is full") ? "Disk full. Recording saved, free some space" : "Recording saved. Retry it from History", "error")
    } else if (!this.recording) {
      this.message("No speech heard")
    }
  }

  private recover() {
    for (const { id, path, createdAt } of this.store.orphans()) {
      if (this.active.has(id)) continue
      this.active.add(id)
      this.recovered.set(id, createdAt)
      this.helper.send({ cmd: "retry", id, path })
    }
  }
}
