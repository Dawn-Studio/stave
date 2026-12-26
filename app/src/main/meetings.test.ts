import { EventEmitter } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { Meeting, MeetingNotes } from "@shared/types"
import type { Helper, HelperEvent } from "./helper"
import { Meetings } from "./meetings"
import { checkNotes, nameSpeakers, promptInput } from "./notes"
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
const event = (value: HelperEvent) => bus.emit("event", value)
const sent = (cmd: string) => send.mock.calls.map(([command]) => command).filter((command) => command.cmd === cmd)
const settle = () => new Promise((resolve) => setTimeout(resolve, 5))

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "flow-"))
  store = new Store(dir)
  send = vi.fn(() => true)
  bus = Object.assign(new EventEmitter(), { send })
  write = vi.fn(async () => NOTES)
  meetings = new Meetings(store, bus as unknown as Helper, join(dir, "meetings"), join(dir, "none"), write as never)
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

it("picks up a meeting that was cut off", () => {
  const id = record()
  writeFileSync(join(meetings.folder(id), "mic.wav"), "x")
  bus.emit("exit")
  expect(meetings.current).toBeNull()
  event({ event: "model", state: "ready" })
  expect(sent("meetingProcess").map((command) => command.id)).toEqual([id])
  event({ event: "model", state: "ready" })
  expect(sent("meetingProcess")).toHaveLength(1)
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
