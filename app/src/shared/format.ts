import type { Meeting, MeetingNotes, NotePoint } from "./types"

/** 03:41, or 1:03:41 from an hour on. */
export function clock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const minutes = `${String(Math.floor(total / 60) % 60).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`
  return total >= 3600 ? `${Math.floor(total / 3600)}:${minutes}` : minutes
}

export const speakerName = (meeting: Pick<Meeting, "speakers">, id: string) => meeting.speakers[id] || (id === "me" ? "Me" : `Speaker ${id}`)

/** Every point in a fixed order, so that one can be named by its place. */
export const notePoints = (notes: MeetingNotes): NotePoint[] => [...notes.nextSteps, ...notes.decisions, ...notes.questions, ...notes.topics.flatMap((topic) => topic.points)]
