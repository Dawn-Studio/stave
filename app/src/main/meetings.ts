import { EventEmitter } from "node:events"
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statfsSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { setImmediate } from "node:timers/promises"
import { clock, notePoints } from "@shared/format"
import type { DictionaryEntry, Meeting, MeetingChange, MeetingDetail } from "@shared/types"
import type { Helper } from "./helper"
import { log, reason } from "./log"
import { loadMeeting, readNotes, readTranscript } from "./meeting-files"
import { notesMarkdown, transcriptMarkdown, writeNotes } from "./notes"
import type { HelperEvent } from "./protocol"
import { isId } from "./schemas"
import { meetingPassages } from "./search"
import type { Store } from "./store"
import { dictionaryReplacer } from "./text"

type MeetingEvent = Extract<HelperEvent, { event: "meeting" }>
const UNTITLED = "Untitled meeting"
/** An hour of both sides is about 230 MB, and the Mac needs room too. */
const ROOM = 1_000_000_000
/** Louder than this counts as something heard. */
const HEARD = 0.002
const QUIET = 10 * 60_000
/** A meeting the helper stopped on this often is not tried again by itself. */
const ATTEMPTS = 3

const outside = {
  write: writeNotes,
  freeBytes: (dir: string) => { const { bavail, bsize } = statfsSync(dir); return bavail * bsize },
}

/**
 * One folder per meeting with plain files: audio.m4a, transcript.json, transcript.md, notes.json, notes.md.
 * The database holds only what the list needs.
 */
export class Meetings extends EventEmitter<{ changed: []; progress: [{ id: string; value: number }]; message: [string] }> {
  /** The meeting being recorded. */
  current: Meeting | null = null
  /** With the helper. */
  private readonly working = new Set<string>()
  /** With Claude. */
  private readonly writing = new Set<string>()
  private readonly attempts = new Map<string, number>()
  /** When the recorder stopped during the current meeting, until it runs again. */
  private brokenAt: number | null = null
  /** The recorder was asked to go on and has not answered yet. */
  private resuming = false
  /** You asked to stop, and the recorder has not answered yet. */
  private stopping = false
  /** Meetings whose files are written once you stop typing. */
  private readonly unexported = new Map<string, NodeJS.Timeout>()
  private closed = false
  private heardAt = 0
  private readonly outside: typeof outside

  constructor(
    private readonly store: Store,
    private readonly helper: Pick<Helper, "send" | "on">,
    private readonly dir: string,
    private readonly speakerModel: string,
    replace: Partial<typeof outside> = {},
  ) {
    super()
    this.outside = { ...outside, ...replace }
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    chmodSync(dir, 0o700)
    if (store.restored) this.adopt()
    store.rebuildIndex((id) => this.passages(id))
    helper.on("event", (event) => {
      if (event.event === "meeting") this.handle(event)
      else if (event.event === "meetingLevel") this.listen(Math.max(event.mic, event.system))
      else if (event.event === "started") {
        this.resume()
        this.recover()
      }
    })
    helper.on("exit", () => {
      for (const id of this.working) this.attempts.set(id, (this.attempts.get(id) ?? 0) + 1)
      this.working.clear()
      this.resuming = false
      if (!this.current) return
      if (this.stopping) return this.finishRecording(this.current)
      this.brokenAt ??= Date.now()
      this.emit("message", "The recorder stopped. Starting it again")
    })
  }

  /** The copy of the database can be older than the last meetings. Their folders are still there. */
  private adopt() {
    for (const id of readdirSync(this.dir)) {
      if (!isId(id) || this.store.meeting(id)) continue
      const notes = readNotes(this.dir, id)
      const lines = readTranscript(this.dir, id)
      this.store.saveMeeting({
        id, title: notes?.title || UNTITLED, startedAt: Math.round(statSync(this.folder(id)).birthtimeMs), seconds: lines.at(-1)?.end ?? 0,
        // Without a transcript it is made as soon as the recorder runs.
        state: lines.length ? "ready" : "processing", message: null, notesState: notes ? "ready" : "none", notesMessage: null,
        myNotes: "", speakers: {}, autoNotes: false,
      })
    }
  }

  folder(id: string) { return join(this.dir, id) }

  start(now = Date.now()) {
    if (this.current) return
    if (this.outside.freeBytes(this.dir) < ROOM) {
      this.emit("message", "Not recording: less than 1 GB is free on this Mac")
      return
    }
    const id = crypto.randomUUID().toUpperCase()
    mkdirSync(this.folder(id), { mode: 0o700 })
    this.current = {
      id, title: UNTITLED, startedAt: now, seconds: 0, state: "recording", message: null,
      notesState: "none", notesMessage: null, myNotes: "", speakers: {},
      autoNotes: this.store.getSettings().autoNotes,
    }
    this.heardAt = now
    this.save(this.current)
    if (!this.helper.send({ cmd: "meetingStart", id, folder: this.folder(id), elapsed: 0 })) this.startFailed(this.current, "The recorder is not running")
  }

  stop() {
    if (!this.current || this.stopping) return
    // Without a recorder there is nothing to stop: what it saved is transcribed when it is back. One that is about to
    // go on must be told, or it would keep recording.
    const listening = this.brokenAt === null || this.resuming
    if (listening && this.helper.send({ cmd: "meetingStop" })) this.stopping = true
    else this.finishRecording(this.current)
  }

  transcribe(id: string) {
    const meeting = this.store.meeting(id)
    if (!meeting || this.working.has(id) || this.writing.has(id) || this.current?.id === id) return
    // What went wrong during the recording stays with it.
    this.save({ ...meeting, state: "processing", message: meeting.state === "processing" ? meeting.message : null })
    const sent = this.helper.send({ cmd: "meetingProcess", id, folder: this.folder(id), ...(existsSync(this.speakerModel) ? { speakerModel: this.speakerModel } : {}) })
    if (sent) this.working.add(id) // Otherwise it is picked up when the helper is back.
  }

  async writeNotes(id: string) {
    const meeting = loadMeeting(this.store, this.dir, id)
    if (!meeting?.lines.length || this.writing.has(id) || this.working.has(id)) return
    const { lines, notes: _, ...row } = meeting
    this.writing.add(id)
    this.save({ ...row, notesState: "writing", notesMessage: null })
    try {
      const notes = await this.outside.write(row, lines)
      const latest = this.store.meeting(id)
      if (!latest) return // Deleted while Claude was writing.
      const file = join(this.folder(id), "notes.json")
      if (existsSync(file)) copyFileSync(file, join(this.folder(id), "notes.previous.json"))
      this.writeFile(id, "notes.json", JSON.stringify(notes, null, 2))
      this.save({ ...latest, title: latest.title === UNTITLED && notes.title ? notes.title : latest.title, notesState: "ready" })
      this.export(id)
    } catch (error) {
      log(`notes failed: ${reason(error)}`)
      const latest = this.store.meeting(id)
      if (latest) this.save({ ...latest, notesState: "failed", notesMessage: reason(error) })
    } finally {
      this.writing.delete(id)
    }
  }

  update(id: string, change: MeetingChange) {
    const meeting = this.store.meeting(id)
    if (!meeting) return
    const next = {
      ...meeting,
      title: change.title === undefined ? meeting.title : change.title.trim() || UNTITLED,
      myNotes: change.myNotes ?? meeting.myNotes,
      speakers: change.speakers ?? meeting.speakers,
      autoNotes: change.autoNotes ?? meeting.autoNotes,
    }
    if (this.current?.id === id) this.current = next
    if (change.myNotes !== undefined && Object.keys(change).length === 1) {
      // Saved with every key. The files, the search index and the lists can wait for a pause.
      this.store.saveMeeting(next)
      if (next.state === "ready") this.exportSoon(id)
      return
    }
    this.save(next)
    if (next.state === "ready") this.export(id)
  }

  /** Speech recognition and Claude both make mistakes, and you were there. */
  correctLine(id: string, line: number, text: string) {
    const lines = readTranscript(this.dir, id)
    const item = lines[line]
    if (item && !this.working.has(id)) this.correct(id, "transcript.json", lines, text, (corrected) => { item.text = corrected })
  }

  correctNote(id: string, point: number | null, text: string) {
    const notes = readNotes(this.dir, id)
    if (!notes || this.writing.has(id)) return
    if (point === null) return this.correct(id, "notes.json", notes, text, (corrected) => { notes.summary = corrected })
    const item = notePoints(notes)[point]
    if (item) this.correct(id, "notes.json", notes, text, (corrected) => { item.text = corrected })
  }

  /** Changes one text inside the content of a file. Empty text is not a correction. */
  private correct(id: string, file: string, content: unknown, text: string, set: (text: string) => void) {
    if (!text.trim() || !this.store.meeting(id)) return
    set(text.trim())
    this.writeFile(id, file, JSON.stringify(content, null, 2))
    this.export(id)
    this.emit("changed")
  }

  /** This entry of the dictionary came or went, and it applies to old meetings too. One at a time, so that dictating goes on. */
  async refresh(entry: Pick<DictionaryEntry, "write" | "heard">) {
    const spell = dictionaryReplacer([entry])
    for (const { id, state } of this.store.meetings()) {
      await setImmediate()
      if (this.closed) return
      if (state !== "ready" || !readTranscript(this.dir, id).some(({ text }) => spell(text) !== text)) continue
      try { this.export(id) } catch (error) { log(`a meeting was not updated: ${reason(error)}`) }
    }
  }

  /** Writes what is still waiting. The database closes next. */
  close() {
    for (const id of [...this.unexported.keys()]) this.exportNow(id)
    this.closed = true
  }

  remove(id: string) {
    if (this.current?.id === id || this.working.has(id) || !this.store.meeting(id)) return
    this.store.removeMeeting(id)
    rmSync(this.folder(id), { recursive: true, force: true })
    this.emit("changed")
  }

  /** Same rule as for dictations: old audio goes, text stays, and nothing untranscribed is touched. */
  expireAudio(days: number, now = Date.now()) {
    if (days <= 0) return
    for (const meeting of this.store.meetings()) {
      if (meeting.state === "ready" && !this.working.has(meeting.id) && meeting.startedAt < now - days * 86_400_000) rmSync(this.audio(meeting.id), { force: true })
    }
  }

  detail(id: string): MeetingDetail | null {
    const meeting = loadMeeting(this.store, this.dir, id)
    return meeting && { ...meeting, hasAudio: existsSync(this.audio(id)) }
  }

  audio(id: string) { return join(this.folder(id), "audio.m4a") }

  markdown(id: string): string {
    const detail = this.detail(id)
    return detail ? notesMarkdown(detail, detail.notes, detail.lines) : ""
  }

  private passages(id: string) {
    const meeting = loadMeeting(this.store, this.dir, id)
    return meeting ? meetingPassages(meeting) : []
  }

  private writeFile(id: string, name: string, text: string) {
    const path = join(this.folder(id), name)
    writeFileSync(`${path}.new`, text, { mode: 0o600 })
    renameSync(`${path}.new`, path)
  }

  /** The Markdown copies are for reading elsewhere, for example with Claude Code. */
  private export(id: string) {
    const detail = this.detail(id)
    if (!detail) return
    this.writeFile(id, "notes.md", notesMarkdown(detail, detail.notes, detail.lines))
    // No lines can also mean a damaged file. Then the readable copy is all there is.
    if (detail.lines.length) this.writeFile(id, "transcript.md", transcriptMarkdown(detail, detail.lines))
    this.store.indexMeeting(detail, meetingPassages(detail))
  }

  private exportSoon(id: string) {
    clearTimeout(this.unexported.get(id))
    this.unexported.set(id, setTimeout(() => this.exportNow(id), 1000))
  }

  private exportNow(id: string) {
    clearTimeout(this.unexported.get(id))
    this.unexported.delete(id)
    try { this.export(id) } catch (error) { log(`the files of a meeting were not written: ${reason(error)}`) }
    this.emit("changed")
  }

  private save(meeting: Meeting) {
    this.store.saveMeeting(meeting)
    this.emit("changed")
  }

  /** Only for a meeting that never began: it has no recording yet, so nothing is lost with its folder. */
  private startFailed(meeting: Meeting, message: string) {
    this.current = null
    this.stopping = false
    this.store.removeMeeting(meeting.id)
    rmSync(this.folder(meeting.id), { recursive: true, force: true })
    this.emit("changed")
    this.emit("message", message)
  }

  private finishRecording(meeting: Meeting) {
    this.current = null
    this.brokenAt = null
    this.resuming = false
    this.stopping = false
    const latest = this.store.meeting(meeting.id) ?? meeting
    this.save({ ...latest, seconds: (Date.now() - meeting.startedAt) / 1000, state: "processing" })
    this.transcribe(meeting.id)
  }

  /** Goes on with the recording in the same files, with silence for the time that is missing. */
  private resume() {
    if (!this.current || this.brokenAt === null) return
    const { id, startedAt } = this.current
    this.resuming = this.helper.send({ cmd: "meetingStart", id, folder: this.folder(id), elapsed: (Date.now() - startedAt) / 1000 })
  }

  /** A problem during the recording: told at once, and kept with the meeting. */
  private problem(meeting: Meeting, text: string) {
    this.save({ ...meeting, message: sentences(meeting.message, text) })
    this.emit("message", text)
  }

  private listen(level: number) {
    if (level > HEARD) this.heardAt = Date.now()
    if (!this.current || Date.now() - this.heardAt < QUIET) return
    this.heardAt = Date.now()
    this.emit("message", "Still recording the meeting. Nothing was heard for 10 minutes")
  }

  private handle(event: MeetingEvent) {
    const meeting = this.store.meeting(event.id)
    if (!meeting) return
    switch (event.state) {
      case "recording":
        if (this.brokenAt !== null) {
          const lost = Math.max(1, Math.round((Date.now() - this.brokenAt) / 1000))
          const gap = `About ${lost} ${lost === 1 ? "second is" : "seconds are"} missing at ${clock((this.brokenAt - meeting.startedAt) / 1000)}`
          this.brokenAt = null
          this.resuming = false
          this.problem(meeting, sentences(gap, event.warning) ?? gap)
        } else if (event.warning) this.problem(meeting, event.warning)
        break
      case "startFailed":
        if (this.current?.id !== meeting.id) break // It has ended, and its recording stays.
        if (this.brokenAt === null) this.startFailed(meeting, event.message)
        else {
          this.problem(meeting, `The recording ended early. ${event.message}`)
          this.finishRecording(meeting)
        }
        break
      case "problem": this.problem(meeting, event.message); break
      case "stopped": if (this.current?.id === meeting.id) this.finishRecording(meeting); break
      case "progress": this.emit("progress", { id: event.id, value: event.value }); break
      case "failed":
        this.working.delete(event.id)
        this.save({ ...meeting, state: "failed", message: event.message })
        break
      case "ready":
        this.working.delete(event.id)
        this.attempts.delete(event.id)
        this.save({
          ...meeting, state: "ready", seconds: event.seconds,
          message: sentences(meeting.message, event.lines ? event.warning : "No speech was found in the recording"),
        })
        this.export(event.id)
        if (event.lines && meeting.autoNotes) void this.writeNotes(event.id)
        break
    }
  }

  /** Picks up meetings that were cut off by a crash or a restart. */
  private recover() {
    for (const meeting of this.store.meetings()) {
      if (meeting.id === this.current?.id || this.working.has(meeting.id)) continue
      if (meeting.notesState === "writing" && !this.writing.has(meeting.id)) this.save({ ...meeting, notesState: "failed", notesMessage: "Interrupted" })
      if (meeting.state !== "recording" && meeting.state !== "processing") continue
      if ((this.attempts.get(meeting.id) ?? 0) >= ATTEMPTS) {
        this.save({ ...meeting, state: "failed", message: "Transcribing stopped several times" })
        continue
      }
      const files = existsSync(this.folder(meeting.id)) ? readdirSync(this.folder(meeting.id)) : []
      if (files.some((file) => file === "mic.wav" || file === "audio.m4a")) this.transcribe(meeting.id)
      else this.save({ ...meeting, state: "failed", message: "Nothing was recorded" })
    }
  }
}

const sentences = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(". ") || null
