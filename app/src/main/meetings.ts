import { EventEmitter } from "node:events"
import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Meeting, MeetingDetail, TranscriptLine } from "@shared/types"
import type { Helper, HelperEvent } from "./helper"
import { loadMeeting, meetingLines } from "./meeting-files"
import { notesMarkdown, transcriptMarkdown, writeNotes } from "./notes"
import { meetingPassages } from "./search"
import type { Store } from "./store"

type MeetingEvent = Extract<HelperEvent, { event: "meeting" }>
const UNTITLED = "Untitled meeting"

/**
 * One folder per meeting with plain files: audio.m4a, transcript.json, transcript.md, notes.json, notes.md.
 * The database holds only what the list needs.
 */
export class Meetings extends EventEmitter<{ changed: []; progress: [{ id: string; value: number }]; message: [string] }> {
  /** The meeting being recorded. */
  current: Meeting | null = null
  private readonly working = new Set<string>()

  constructor(
    private readonly store: Store,
    private readonly helper: Pick<Helper, "send" | "on">,
    private readonly dir: string,
    private readonly speakerModel: string,
    private readonly write: typeof writeNotes = writeNotes,
  ) {
    super()
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    chmodSync(dir, 0o700)
    store.rebuildIndex((id) => this.passages(id))
    helper.on("event", (event) => {
      if (event.event === "meeting") this.handle(event)
      else if (event.event === "model" && event.state === "ready") this.recover()
    })
    helper.on("exit", () => {
      // The helper closes its files on the way out; what was recorded is transcribed once it is back.
      if (this.current) this.finishRecording(this.current, "The recorder stopped early")
      this.working.clear()
    })
  }

  folder(id: string) { return join(this.dir, id) }

  start(now = Date.now()) {
    if (this.current) return
    const id = crypto.randomUUID().toUpperCase()
    mkdirSync(this.folder(id), { mode: 0o700 })
    this.current = {
      id, title: UNTITLED, startedAt: now, seconds: 0, state: "recording", message: null,
      notesState: "none", notesMessage: null, myNotes: "", speakers: {},
    }
    this.save(this.current)
    if (!this.helper.send({ cmd: "meetingStart", id, folder: this.folder(id) })) this.startFailed(id, "The recorder is not running")
  }

  stop() { if (this.current) this.helper.send({ cmd: "meetingStop" }) }

  transcribe(id: string) {
    const meeting = this.store.meeting(id)
    if (!meeting || this.working.has(id) || this.current?.id === id) return
    this.working.add(id)
    this.save({ ...meeting, state: "processing", message: null })
    this.helper.send({ cmd: "meetingProcess", id, folder: this.folder(id), ...(existsSync(this.speakerModel) ? { speakerModel: this.speakerModel } : {}) })
  }

  async writeNotes(id: string) {
    const meeting = this.store.meeting(id)
    const lines = this.lines(id)
    if (!meeting || meeting.notesState === "writing" || !lines.length) return
    this.save({ ...meeting, notesState: "writing", notesMessage: null })
    try {
      const notes = await this.write(this.store.meeting(id)!, lines)
      const latest = this.store.meeting(id)
      if (!latest) return // Deleted while Claude was writing.
      this.writeFile(id, "notes.json", JSON.stringify(notes, null, 2))
      this.save({ ...latest, title: latest.title === UNTITLED && notes.title ? notes.title : latest.title, notesState: "ready" })
      this.export(id)
    } catch (error) {
      const latest = this.store.meeting(id)
      if (latest) this.save({ ...latest, notesState: "failed", notesMessage: (error as Error).message })
    }
  }

  update(id: string, change: Partial<Pick<Meeting, "title" | "myNotes" | "speakers">>) {
    const meeting = this.store.meeting(id)
    if (!meeting) return
    const next = {
      ...meeting,
      title: change.title === undefined ? meeting.title : change.title.trim() || UNTITLED,
      myNotes: change.myNotes ?? meeting.myNotes,
      speakers: change.speakers ?? meeting.speakers,
    }
    if (this.current?.id === id) this.current = next
    this.save(next)
    if (next.state === "ready") this.export(id)
  }

  remove(id: string) {
    if (this.current?.id === id || this.working.has(id)) return
    this.store.removeMeeting(id)
    rmSync(this.folder(id), { recursive: true, force: true })
    this.emit("changed")
  }

  /** Same rule as for dictations: old audio goes, text stays, and nothing untranscribed is touched. */
  expireAudio(days: number, now = Date.now()) {
    if (days <= 0) return
    for (const meeting of this.store.meetings("")) {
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

  private lines(id: string): TranscriptLine[] { return meetingLines(this.store, this.dir, id) }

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
    this.writeFile(id, "transcript.md", transcriptMarkdown(detail, detail.lines))
    this.store.indexMeeting(detail, meetingPassages(detail))
  }

  private save(meeting: Meeting) {
    this.store.saveMeeting(meeting)
    this.emit("changed")
  }

  private startFailed(id: string, message: string) {
    this.current = null
    this.store.removeMeeting(id)
    rmSync(this.folder(id), { recursive: true, force: true })
    this.emit("changed")
    this.emit("message", message)
  }

  private finishRecording(meeting: Meeting, message: string | null = null) {
    this.current = null
    const latest = this.store.meeting(meeting.id) ?? meeting
    this.save({ ...latest, seconds: (Date.now() - meeting.startedAt) / 1000, state: "processing", message })
  }

  private handle(event: MeetingEvent) {
    const meeting = this.store.meeting(event.id)
    if (!meeting) return
    switch (event.state) {
      case "recording":
        if (event.warning) this.save({ ...meeting, message: event.warning })
        break
      case "startFailed": this.startFailed(event.id, event.message ?? "The meeting could not be recorded"); break
      case "stopped":
        this.finishRecording(meeting)
        this.transcribe(event.id)
        break
      case "progress": this.emit("progress", { id: event.id, value: event.value ?? 0 }); break
      case "failed":
        this.working.delete(event.id)
        this.save({ ...meeting, state: "failed", message: event.message ?? "Transcription failed" })
        break
      case "ready":
        this.working.delete(event.id)
        this.save({
          ...meeting, state: "ready", seconds: event.seconds ?? meeting.seconds,
          message: event.lines ? event.warning ?? null : "No speech was found in the recording",
        })
        this.export(event.id)
        if (event.lines && this.store.getSettings().autoNotes) void this.writeNotes(event.id)
        break
    }
  }

  /** Picks up meetings that were cut off by a crash or a restart. */
  private recover() {
    for (const meeting of this.store.meetings("")) {
      if (meeting.id === this.current?.id || this.working.has(meeting.id)) continue
      if (meeting.notesState === "writing") this.save({ ...meeting, notesState: "failed", notesMessage: "Interrupted" })
      if (meeting.state !== "recording" && meeting.state !== "processing") continue
      const files = existsSync(this.folder(meeting.id)) ? readdirSync(this.folder(meeting.id)) : []
      if (files.some((file) => file === "mic.wav" || file === "audio.m4a")) this.transcribe(meeting.id)
      else this.save({ ...meeting, state: "failed", message: "Nothing was recorded" })
    }
  }
}
