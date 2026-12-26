import { EventEmitter } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { Meeting, MeetingNotes } from "@shared/types"
import type { Helper } from "./helper"
import { Meetings } from "./meetings"
import { ANSWER, checkNotes, CLAUDE_ARGUMENTS, nameSpeakers, promptInput } from "./notes"
import type { HelperEvent } from "./protocol"
import { Store } from "./store"

const LINES = [{ speaker: "1", start: 0, end: 2, text: "Can you fix use auth?" }, { speaker: "me", start: 65, end: 67, text: "Yes, by Friday." }]
const NOTES: MeetingNotes = {
  title: "Auth fix", summary: "I fix it.", topics: [], decisions: [], questions: [],
  nextSteps: [{ owner: "Me", text: "Fix it", due: "Friday", lines: [2] }],
}

let dir: string
let store: Store
let send: ReturnType<typeof vi.fn>
let bus: EventEmitter
let write: ReturnType<typeof vi.fn>
let meetings: Meetings
let freeBytes: number
const event = (value: HelperEvent) => bus.emit("event", value)
const sent = (cmd: string) => send.mock.calls.map(([command]) => command).filter((command) => command.cmd === cmd)
const settle = () => new Promise((resolve) => setTimeout(resolve, 5))

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "flow-"))
  store = new Store(dir)
  send = vi.fn(() => true)
  bus = Object.assign(new EventEmitter(), { send })
  write = vi.fn(async () => NOTES)
  freeBytes = 1e12
  meetings = new Meetings(store, bus as unknown as Helper, join(dir, "meetings"), join(dir, "none"), { write: write as never, freeBytes: () => freeBytes })
})
afterEach(() => { store.close(); rmSync(dir, { recursive: true }) })

function record() {
  meetings.start()
  const id = meetings.current!.id
  event({ event: "meeting", id, state: "recording" })
  return id
}
function finish(id: string) {
  meetings.stop()
  event({ event: "meeting", id, state: "stopped" })
  writeFileSync(join(meetings.folder(id), "transcript.json"), JSON.stringify(LINES))
  writeFileSync(meetings.audio(id), "audio")
  event({ event: "meeting", id, state: "ready", lines: 2, seconds: 67 })
}

it("records, transcribes, writes notes and plain files", async () => {
  store.addDictionary("useAuth", "use auth")
  const id = record()
  meetings.update(id, { myNotes: "auth!" })
  finish(id)
  expect(sent("meetingProcess")).toHaveLength(1)
  await settle()
  expect(meetings.detail(id)).toMatchObject({ title: "Auth fix", state: "ready", notesState: "ready", myNotes: "auth!", seconds: 67, hasAudio: true })
  expect(readFileSync(join(meetings.folder(id), "notes.md"), "utf8")).toContain("- [ ] **Me:** Fix it, Friday (01:05)")
  expect(readFileSync(join(meetings.folder(id), "transcript.md"), "utf8")).toContain("**Speaker 1** 00:00\nCan you fix useAuth?")
})

it("sends nothing to Claude when automatic notes are off", async () => {
  store.updateSettings({ autoNotes: false })
  finish(record())
  await settle()
  expect(write).not.toHaveBeenCalled()
})

it("keeps my own title and speaker names", async () => {
  const id = record()
  meetings.update(id, { title: "Call with Priya" })
  finish(id)
  await settle()
  meetings.update(id, { speakers: { "1": "Priya" } })
  expect(meetings.detail(id)!.title).toBe("Call with Priya")
  expect(readFileSync(join(meetings.folder(id), "transcript.md"), "utf8")).toContain("**Priya** 00:00")
})

it("a Claude error leaves the transcript usable", async () => {
  write.mockRejectedValueOnce(new Error("limit reached"))
  const id = record()
  finish(id)
  await settle()
  expect(meetings.detail(id)).toMatchObject({ state: "ready", notesState: "failed", notesMessage: "limit reached" })
  await meetings.writeNotes(id)
  expect(meetings.detail(id)!.notesState).toBe("ready")
})

it("goes on recording after the recorder stopped", () => {
  const id = record()
  const messages: string[] = []
  meetings.on("message", (text) => messages.push(text))
  meetings.current!.startedAt -= 90_000
  bus.emit("exit")
  expect(meetings.current?.id).toBe(id)
  event({ event: "started" })
  expect(sent("meetingStart").at(-1)).toMatchObject({ id, folder: meetings.folder(id) })
  expect(sent("meetingStart").at(-1).elapsed).toBeCloseTo(90, 0)
  expect(sent("meetingProcess")).toEqual([])
  event({ event: "meeting", id, state: "recording" })
  expect(messages).toHaveLength(2)
  finish(id)
  expect(meetings.detail(id)).toMatchObject({ state: "ready", message: expect.stringContaining("missing at") })
})

it("transcribes what there is when the recorder does not come back", () => {
  const id = record()
  writeFileSync(join(meetings.folder(id), "mic.wav"), "x")
  bus.emit("exit")
  event({ event: "started" })
  event({ event: "meeting", id, state: "startFailed", message: "No microphone found" })
  expect(meetings.current).toBeNull()
  expect(sent("meetingProcess").map((command) => command.id)).toEqual([id])
  expect(store.meeting(id)).toMatchObject({ state: "processing", message: expect.stringContaining("No microphone found") })
})

it("can be stopped while the recorder is away", () => {
  const id = record()
  writeFileSync(join(meetings.folder(id), "mic.wav"), "x")
  bus.emit("exit")
  send.mockReturnValue(false)
  meetings.stop()
  expect(meetings.current).toBeNull()
  send.mockReturnValue(true)
  send.mockClear()
  event({ event: "started" })
  event({ event: "started" })
  expect(send.mock.calls.map(([command]) => command.cmd)).toEqual(["meetingProcess"])
})

it("gives up on a meeting that stops the helper again and again", () => {
  const id = record()
  writeFileSync(join(meetings.folder(id), "mic.wav"), "x")
  meetings.stop()
  event({ event: "meeting", id, state: "stopped" })
  for (let attempt = 0; attempt < 5; attempt++) { bus.emit("exit"); event({ event: "started" }) }
  expect(sent("meetingProcess")).toHaveLength(3)
  expect(store.meeting(id)!.state).toBe("failed")
})

it("does not start without room on the disk", () => {
  freeBytes = 5e8
  const messages: string[] = []
  meetings.on("message", (text) => messages.push(text))
  meetings.start()
  expect(meetings.current).toBeNull()
  expect(messages).toEqual([expect.stringContaining("less than 1 GB")])
})

it("tells about a problem at once and keeps it with the meeting", async () => {
  const id = record()
  const messages: string[] = []
  meetings.on("message", (text) => messages.push(text))
  event({ event: "meeting", id, state: "problem", message: "Your disk is full" })
  finish(id)
  await settle()
  expect(messages).toEqual(["Your disk is full"])
  expect(meetings.detail(id)!.message).toBe("Your disk is full")
})

it("reminds of a recording in which nothing is heard", () => {
  vi.useFakeTimers()
  try {
    record()
    const messages: string[] = []
    meetings.on("message", (text) => messages.push(text))
    const minute = (level: number) => { vi.advanceTimersByTime(60_000); event({ event: "meetingLevel", mic: level, system: 0 }) }
    for (let i = 0; i < 9; i++) minute(0)
    minute(0.1)
    for (let i = 0; i < 9; i++) minute(0)
    expect(messages).toEqual([])
    minute(0)
    expect(messages).toHaveLength(1)
  } finally { vi.useRealTimers() }
})

it("corrects a line and a point, and keeps the notes from before when they are written again", async () => {
  const id = record()
  finish(id)
  await settle()
  meetings.correctLine(id, 1, "Yes, by Monday.")
  meetings.correctNote(id, 0, "Fix it soon")
  meetings.correctNote(id, null, "I fix it on Monday.")
  meetings.correctLine(id, 7, "nothing here")
  meetings.correctNote(id, 0, "  ")
  expect(meetings.detail(id)).toMatchObject({ lines: [LINES[0], { ...LINES[1], text: "Yes, by Monday." }], notes: { summary: "I fix it on Monday.", nextSteps: [{ text: "Fix it soon" }] } })
  expect(store.meetings("monday").map((meeting) => meeting.id)).toEqual([id])
  await meetings.writeNotes(id)
  expect(meetings.detail(id)!.notes!.summary).toBe("I fix it.")
  expect(readFileSync(join(meetings.folder(id), "notes.previous.json"), "utf8")).toContain("on Monday")
})

it("one meeting can be kept from Claude", async () => {
  const id = record()
  meetings.update(id, { autoNotes: false })
  finish(id)
  await settle()
  expect(write).not.toHaveBeenCalled()
})

it("says when a file is damaged", () => {
  const id = record()
  finish(id)
  writeFileSync(join(meetings.folder(id), "transcript.json"), "[{")
  expect(meetings.detail(id)).toMatchObject({ lines: [], message: "The file with the transcript is damaged" })
})

it("a meeting that never started leaves nothing behind", () => {
  meetings.start()
  const id = meetings.current!.id
  event({ event: "meeting", id, state: "startFailed", message: "No microphone found" })
  expect(meetings.current).toBeNull()
  expect(store.meetings("")).toEqual([])
  expect(existsSync(meetings.folder(id))).toBe(false)
})

it("deletes only finished meetings, with their files", async () => {
  const id = record()
  meetings.remove(id)
  expect(store.meeting(id)).not.toBeNull()
  finish(id)
  await settle()
  meetings.remove(id)
  expect(store.meeting(id)).toBeNull()
  expect(existsSync(meetings.folder(id))).toBe(false)
})

it("old audio goes, text stays, failed meetings are untouched", async () => {
  const id = record()
  finish(id)
  await settle()
  const failed: Meeting = { ...store.meeting(id)!, id: "F", state: "failed" }
  store.saveMeeting(failed)
  mkdirSync(meetings.folder("F"))
  writeFileSync(meetings.audio("F"), "audio")
  meetings.expireAudio(30, Date.now() + 40 * 86_400_000)
  expect(meetings.detail(id)).toMatchObject({ hasAudio: false, lines: [{}, {}] })
  expect(existsSync(meetings.audio("F"))).toBe(true)
})

it("checks sources and numbers the lines for Claude", () => {
  expect(checkNotes({ ...NOTES, decisions: [{ text: "x", lines: [2, 9, 0, 2] }, { text: "y", lines: [7] }] }, 2).decisions).toEqual([{ text: "x", lines: [2] }, { text: "y", lines: [] }])
  const input = promptInput({ ...store.meeting(record())!, speakers: { "1": "Priya" } }, LINES)
  expect(input).toContain("[1] 00:00 Priya: Can you")
  expect(input).toContain("[2] 01:05 Me: Yes")
  expect(input).not.toContain("my_notes")
})

it("puts names given later into notes that are already written", () => {
  const notes = { ...NOTES, summary: "Speaker 1 asked, Speaker 12 agreed.", nextSteps: [{ owner: "Speaker 1", text: "Ask Speaker 2", due: "", lines: [1] }] }
  const named = nameSpeakers(notes, { 1: 'Ana "A" Lee', 2: "" })
  expect(named.summary).toBe('Ana "A" Lee asked, Speaker 12 agreed.')
  expect(named.nextSteps[0]).toEqual({ owner: 'Ana "A" Lee', text: "Ask Speaker 2", due: "", lines: [1] })
})

it("asks Claude for a form that Claude Code accepts", () => {
  expect(JSON.stringify(ANSWER)).not.toMatch(/\$schema|minimum|maximum/)
  expect(ANSWER).toMatchObject({ type: "object", additionalProperties: false, required: ["title", "summary", "topics", "decisions", "nextSteps", "questions"] })
})

it("keeps the recording when it is stopped while the recorder starts again, and that fails", () => {
  const id = record()
  writeFileSync(join(meetings.folder(id), "mic.wav"), "x")
  bus.emit("exit")
  event({ event: "started" })
  meetings.stop()
  // The recorder may already be listening, so it has to be told.
  expect(sent("meetingStop")).toHaveLength(1)
  event({ event: "meeting", id, state: "startFailed", message: "No microphone found" })
  expect(existsSync(join(meetings.folder(id), "mic.wav"))).toBe(true)
  expect(store.meeting(id)!.state).toBe("processing")
  event({ event: "meeting", id, state: "startFailed", message: "Late" })
  expect(existsSync(meetings.folder(id))).toBe(true)
})

it("stays stopped when the recorder dies before it answers", () => {
  const id = record()
  writeFileSync(join(meetings.folder(id), "mic.wav"), "x")
  meetings.stop()
  bus.emit("exit")
  expect(meetings.current).toBeNull()
  event({ event: "started" })
  expect(sent("meetingStart")).toHaveLength(1)
  expect(store.meeting(id)!.state).toBe("processing")
})

it("saves my notes with every key, and writes the files after a pause or at the end", () => {
  const id = record()
  finish(id)
  const changed = vi.fn()
  meetings.on("changed", changed)
  meetings.update(id, { myNotes: "call" })
  meetings.update(id, { myNotes: "call Priya" })
  expect(store.meeting(id)!.myNotes).toBe("call Priya")
  expect(changed).not.toHaveBeenCalled()
  expect(store.meetings("priya")).toEqual([])
  meetings.close()
  expect(store.meetings("priya")).toHaveLength(1)
  expect(readFileSync(join(meetings.folder(id), "notes.md"), "utf8")).toContain("call Priya")
})

it("applies a new word only to the meetings it is in", async () => {
  const first = record()
  finish(first)
  meetings.start()
  const other = meetings.current!.id
  event({ event: "meeting", id: other, state: "recording" })
  finish(other)
  writeFileSync(join(meetings.folder(other), "transcript.json"), JSON.stringify([{ speaker: "me", start: 0, end: 1, text: "Lunch?" }]))
  await settle()
  const index = vi.spyOn(store, "indexMeeting")
  store.addDictionary("useAuth", "use auth")
  await meetings.refresh({ write: "useAuth", heard: "use auth" })
  expect(index.mock.calls.map(([meeting]) => meeting.id)).toEqual([first])
})

it("a damaged transcript does not stop the notes from being saved", () => {
  const id = record()
  finish(id)
  const readable = join(meetings.folder(id), "transcript.md")
  const before = readFileSync(readable, "utf8")
  writeFileSync(join(meetings.folder(id), "notes.json"), JSON.stringify(NOTES))
  writeFileSync(join(meetings.folder(id), "transcript.json"), "[")
  meetings.update(id, { title: "Still works" })
  expect(store.meetings("still works")).toHaveLength(1)
  expect(readFileSync(readable, "utf8")).toBe(before)
})

it("Claude gets no tools, servers or settings", () => {
  expect(CLAUDE_ARGUMENTS.join(" ")).toContain("--tools  --strict-mcp-config --safe-mode")
})

it("finds meetings again that the restored database does not know", () => {
  const id = record()
  finish(id)
  store.removeMeeting(id)
  Object.assign(store, { restored: true })
  const again = new Meetings(store, bus as unknown as Helper, join(dir, "meetings"), "")
  expect(again.detail(id)).toMatchObject({ state: "ready", seconds: 67, title: "Untitled meeting" })
})
