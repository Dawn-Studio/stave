import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { Meeting, MeetingNotes, TranscriptLine } from "@shared/types"
import { nameSpeakers } from "./notes"
import type { Store } from "./store"
import { applyDictionary } from "./text"

export interface MeetingContent extends Meeting { lines: TranscriptLine[]; notes: MeetingNotes | null }

function read<T>(path: string, fallback: T): T {
  try { return JSON.parse(readFileSync(path, "utf8")) as T } catch { return fallback }
}

export function meetingLines(store: Store, dir: string, id: string): TranscriptLine[] {
  const dictionary = store.dictionary()
  return read<TranscriptLine[]>(join(dir, id, "transcript.json"), []).map((line) => ({ ...line, text: applyDictionary(line.text, dictionary) }))
}

/** A meeting with its transcript and notes, names and dictionary applied. Only reads. */
export function loadMeeting(store: Store, dir: string, id: string): MeetingContent | null {
  const meeting = store.meeting(id)
  if (!meeting) return null
  const notes = read<MeetingNotes | null>(join(dir, id, "notes.json"), null)
  return { ...meeting, lines: meetingLines(store, dir, id), notes: notes && nameSpeakers(notes, meeting.speakers) }
}
