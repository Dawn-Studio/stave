import { EventEmitter } from "node:events"
import { existsSync } from "node:fs"
import { join } from "node:path"
import type { HelperStatus, HotkeyChoice, PillState, Settings } from "@shared/types"
import type { Helper } from "./helper"
import { log, reason } from "./log"
import type { Music } from "./music"
import type { HelperEvent } from "./protocol"
import type { Store } from "./store"
import { processTranscript } from "./text"

/** A recording the helper stopped on this often is not tried again by itself. */
const ATTEMPTS = 3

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
  private handsFree = false
  /** Dictations that did not get into the database. */
  private readonly unsaved = new Set<string>()
  /** The last dictation when it is one of those, so that pasting it again does not bring back an older one. */
  private unsavedText: string | null = null
  /** How often the helper stopped while it worked on a recording. */
  private readonly attempts = new Map<string, number>()
  private absence: NodeJS.Timeout | undefined

  constructor(private readonly store: Store, private readonly helper: Pick<Helper, "send" | "restart" | "on">, private readonly modelsDir: string, private readonly music?: Pick<Music, "pause" | "resume">) {
    super()
    helper.on("event", (event) => this.handle(event))
    helper.on("exit", () => {
      const wasRecording = this.recording !== null
      this.recording = null
      this.music?.resume()
      for (const id of this.active) this.attempts.set(id, (this.attempts.get(id) ?? 0) + 1)
      this.active.clear()
      this.setStatus({ running: false, model: "loading" })
      // It is usually back within a second. If not, the hotkey does nothing and someone has to say so.
      this.absence ??= setTimeout(() => this.notify("The recorder is not running. Open Own Flow", "error"), 5000)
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
      sounds: settings.sounds,
      vocabulary: this.store.dictionary().map((entry) => entry.write),
      ...(found ? { model } : {}),
    })
  }

  updateSettings(change: Partial<Settings>): Settings {
    const settings = this.store.updateSettings(change)
    if (["hotkeys", "pasteHotkey", "activation", "microphone", "model", "liveWords", "sounds"].some((key) => key in change)) {
      this.configure()
      this.helper.send({ cmd: "status" })
    }
    return settings
  }

  retry(id: string) {
    if (this.helper.send({ cmd: "retry", id, path: this.store.audioPath(id) })) this.active.add(id)
    else this.notify("The recorder is starting. Try again in a moment", "error")
  }

  pasteLast() {
    const text = this.unsavedText ?? this.store.lastText()
    if (text) this.helper.send({ cmd: "insert", id: "", text: this.forInsertion(text) })
    else this.notify("Nothing to paste yet")
  }

  private forInsertion(text: string) { return this.store.getSettings().trailingSpace ? `${text} ` : text }

  private setStatus(change: Partial<HelperStatus>) {
    this.status = { ...this.status, ...change }
    this.emit("status", this.status)
  }

  /** Shows a message, next to the level while something is being recorded. */
  notify(text: string, tone: "info" | "error" = "info") {
    this.emit("pill", this.recording ? { kind: "recording", handsFree: this.handsFree, note: text } : { kind: "message", text, tone })
  }

  private save(what: string, work: () => void): boolean {
    try { work(); return true } catch (error) { log(`${what} was not saved: ${reason(error)}`); return false }
  }

  private handle(event: HelperEvent) {
    switch (event.event) {
      case "started":
        clearTimeout(this.absence)
        this.absence = undefined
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
      case "notice": this.notify(event.message); break
      case "pasteLast": this.pasteLast(); break
      case "hotkey": this.emit("hotkey", event); break
      case "error": this.notify(event.message, "error"); break
      case "transcript": this.handleTranscript(event); break
      case "inserted": {
        if (event.id) {
          log(`inserted: ${event.result} after ${Math.round(event.totalMs ?? 0)} ms`)
          this.save("the result", () => this.store.markInserted(event.id, event.result, event.totalMs ?? null))
          this.emit("dictations")
        }
        const unsaved = this.unsaved.delete(event.id) ? "Not saved to History. Is the disk full?" : null
        const problem = {
          typed: null,
          pasted: null,
          targetChanged: `You switched apps. ${this.store.getSettings().pasteHotkey.label} pastes it here`,
          copied: "Copied. Press ⌘V to paste",
          unread: "Not pasted. The text is on your clipboard",
          interrupted: `Not pasted, you copied something else. ${this.store.getSettings().pasteHotkey.label} pastes it here`,
        }[event.result] ?? unsaved
        if (problem) this.notify(problem)
        else if (!this.recording) this.emit("pill", { kind: "hidden" })
        break
      }
    }
  }
  private sawDenied = false

  private handleState(state: Extract<HelperEvent, { event: "state" }>["state"], id?: string) {
    if ((state === "idle" || state === "transcribing") && id && this.recording && id !== this.recording) {
      if (state === "idle") this.active.delete(id)
      return // The one before. The next recording already runs.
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
      this.handsFree = state === "handsFree"
      this.emit("pill", { kind: "recording", handsFree: this.handsFree })
    }
  }

  private handleTranscript(event: Transcript) {
    this.active.delete(event.id)
    const raw = event.text ?? ""
    const settings = this.store.getSettings()
    const text = processTranscript(raw, settings, this.store.dictionary())
    log(`transcribed ${event.seconds.toFixed(1)} s: ${event.outcome}${event.transcribeMs === undefined ? "" : ` in ${Math.round(event.transcribeMs)} ms`}${event.retry ? ", again" : ""}${event.message ? `, ${event.message}` : ""}`)
    if (event.retry && !this.recovered.has(event.id)) {
      const before = this.store.dictation(event.id)
      if (!before) return // Deleted in the meantime, and it stays deleted.
      if (before.text && !text) return this.notify("That did not work. Your text is unchanged", "error")
    }
    // Saved before anything is inserted, so a failed paste never loses the words.
    const saved = this.save("a dictation", () => this.store.saveTranscript({
      id: event.id, outcome: event.outcome, raw, text, message: event.message, app: event.app, device: event.device,
      seconds: event.seconds, transcribeMs: event.transcribeMs, createdAt: this.recovered.get(event.id),
    }))
    this.recovered.delete(event.id)
    this.emit("dictations")
    if (event.retry) {
      // The helper stopped while it worked on this one, so nothing was inserted.
      if (this.attempts.delete(event.id) && text) this.notify(`Your words are back. ${settings.pasteHotkey.label} pastes them`)
      return
    }

    if (event.outcome === "ok" && text) {
      // With a full disk, the words in the text field are the only copy.
      if (!saved) this.unsaved.add(event.id)
      this.unsavedText = saved ? null : text
      this.helper.send({ cmd: "insert", id: event.id, text: this.forInsertion(text), pid: event.pid, releasedAt: event.releasedAt })
    } else if (event.outcome === "microphoneSilent") {
      this.notify(`No sound from ${event.device || "the microphone"}`, "error")
    } else if (event.outcome === "failed") {
      this.notify(event.message?.startsWith("Your disk is full") ? "Disk full. Recording saved, free some space" : "Recording saved. Retry it from History", "error")
    } else if (event.outcome === "cancelled") {
      this.notify("Cancelled. In History for a day")
    } else if (!this.recording) {
      this.notify("No speech heard")
    }
  }

  private recover() {
    for (const { id, path, createdAt, seconds } of this.store.orphans()) {
      if (this.active.has(id)) continue
      if ((this.attempts.get(id) ?? 0) >= ATTEMPTS) {
        // In History it can be played, tried again or deleted.
        this.save("a recording", () => this.store.saveTranscript({ id, outcome: "failed", raw: "", text: "", message: "The recorder stopped on it several times", seconds, createdAt }))
        this.emit("dictations")
        continue
      }
      this.active.add(id)
      this.recovered.set(id, createdAt)
      this.helper.send({ cmd: "retry", id, path })
    }
  }
}
