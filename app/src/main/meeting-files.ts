import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { z } from "zod"
import type { Meeting, MeetingNotes, TranscriptLine } from "@shared/types"
import { log, reason } from "./log"
import { nameSpeakers } from "./notes"
import { notesSchema, transcriptSchema } from "./schemas"
import type { Store } from "./store"
import { dictionaryReplacer } from "./text"

export interface MeetingContent extends Meeting { lines: TranscriptLine[]; notes: MeetingNotes | null }

/** null when there is no such file. A file that cannot be understood is reported, not taken for a missing one. */
function read<T>(path: string, schema: z.ZodType<T>, damaged: () => void): T | null {
  if (!existsSync(path)) return null
  try { return schema.parse(JSON.parse(readFileSync(path, "utf8"))) } catch (error) {
    log(`a meeting file could not be read: ${error instanceof SyntaxError ? "not JSON" : reason(error)}`)
    damaged()
    return null
  }
}

/** The files as they are, without names or dictionary. */
export const readTranscript = (dir: string, id: string, damaged = () => {}) => read(join(dir, id, "transcript.json"), transcriptSchema, damaged) ?? []
export const readNotes = (dir: string, id: string, damaged = () => {}) => read(join(dir, id, "notes.json"), notesSchema, damaged)

/** A meeting with its transcript and notes, names and dictionary applied. Only reads. */
export function loadMeeting(store: Store, dir: string, id: string): MeetingContent | null {
  const meeting = store.meeting(id)
  if (!meeting) return null
  const damaged: string[] = []
  const spell = dictionaryReplacer(store.dictionary())
  const lines = readTranscript(dir, id, () => damaged.push("transcript")).map((line) => ({ ...line, text: spell(line.text) }))
  const notes = readNotes(dir, id, () => damaged.push("notes"))
  return {
    ...meeting, lines, notes: notes && nameSpeakers(notes, meeting.speakers),
    message: damaged.length ? `The file with the ${damaged.join(" and ")} is damaged` : meeting.message,
  }
}
