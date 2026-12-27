import type { DatabaseSync } from "node:sqlite"
import { speakerName } from "@shared/format"
import type { MeetingContent } from "./meeting-files"

/** Raise this when the way passages are cut or stored changes: the app then builds the index again. */
export const INDEX_VERSION = 2

export const SECTIONS = ["summary", "topics", "decisions", "next_steps", "questions", "my_notes", "transcript"] as const
type Section = (typeof SECTIONS)[number]

export interface Passage { kind: Section | "dictation"; title: string; label: string; text: string; lines: string }
export interface Match extends Passage { source: "meeting" | "dictation"; parent: string; at: number; snippet: string }
export interface Group { parent: string; source: "meeting" | "dictation"; at: number; matches: Match[]; more: number; partial: boolean }
export interface SearchOptions {
  query?: string; sources: ("meeting" | "dictation")[]; section?: Section; from?: number; to?: number; app?: string
  limit: number; offset: number; perMeeting: number
}

/** Long enough to hold a thought, short enough that a match points at the right minute. */
const PASSAGE = 700

/** Every decision, next step and stretch of transcript is found on its own, not only the meeting as a whole. */
export function meetingPassages(meeting: MeetingContent): Passage[] {
  const passages: Passage[] = []
  const add = (kind: Section, label: string, text: string, lines = "") => { if (text.trim()) passages.push({ kind, title: meeting.title, label, text: text.trim(), lines }) }
  const { notes } = meeting
  if (notes) {
    add("summary", "Summary", notes.summary)
    for (const topic of notes.topics) for (const point of topic.points) add("topics", topic.heading, point.text, point.lines.join(","))
    for (const point of notes.decisions) add("decisions", "Decision", point.text, point.lines.join(","))
    for (const step of notes.nextSteps) add("next_steps", "Next step", `${step.owner ? `${step.owner}: ` : ""}${step.text}${step.due ? ` (due ${step.due})` : ""}`, step.lines.join(","))
    for (const point of notes.questions) add("questions", "Open question", point.text, point.lines.join(","))
  }
  add("my_notes", "My notes", meeting.myNotes)
  let start = 0
  let text = ""
  meeting.lines.forEach((line, index) => {
    text += `${text && "\n"}${speakerName(meeting, line.speaker)}: ${line.text}`
    if (text.length < PASSAGE && index < meeting.lines.length - 1) return
    add("transcript", "Transcript", text, start === index ? `${index + 1}` : `${start + 1}-${index + 1}`)
    start = index + 1
    text = ""
  })
  return passages
}

export function createIndex(db: DatabaseSync) {
  db.exec(`CREATE VIRTUAL TABLE passages USING fts5(
    title, label, text, source UNINDEXED, parent UNINDEXED, at UNINDEXED, kind UNINDEXED, lines UNINDEXED,
    tokenize = "porter unicode61 remove_diacritics 2");
    INSERT INTO passages (passages, rank) VALUES ('secure-delete', 1)`) // Deleted words leave the file at once.
}

export function removePassages(db: DatabaseSync, parent: string) { db.prepare("DELETE FROM passages WHERE parent = ?").run(parent) }

export function savePassages(db: DatabaseSync, source: "meeting" | "dictation", parent: string, at: number, passages: Passage[]) {
  // All or nothing. A savepoint also works inside a transaction.
  db.exec("SAVEPOINT passages")
  try {
    removePassages(db, parent)
    const insert = db.prepare("INSERT INTO passages (title, label, text, source, parent, at, kind, lines) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    for (const passage of passages) insert.run(passage.title, passage.label, passage.text, source, parent, at, passage.kind, passage.lines)
    db.exec("RELEASE passages")
  } catch (error) {
    db.exec("ROLLBACK TO passages; RELEASE passages")
    throw error
  }
}

/** The first passage of each meeting that holds exactly these characters, for searching while typing. */
export function findInMeetings(db: DatabaseSync, query: string): Map<string, { match: string; line: number | null }> {
  const rows = db.prepare("SELECT parent, text, kind, lines FROM passages WHERE source = 'meeting' AND contains(text, ?) ORDER BY rowid DESC")
    .all(query.toLowerCase()) as { parent: string; text: string; kind: string; lines: string }[]
  return new Map(rows.map(({ parent, text, kind, lines }) => {
    const at = Math.max(0, text.toLowerCase().indexOf(query.toLowerCase()))
    const start = at < 60 ? 0 : text.indexOf(" ", at - 50) + 1
    const match = `${start ? "…" : ""}${text.slice(start, at + query.length + 80).replace(/\s+/g, " ")}${text.length > at + query.length + 80 ? "…" : ""}`
    return [parent, { match, line: kind === "transcript" ? parseInt(lines) || null : null }]
  }))
}

/** Matches the text anywhere, with % and _ as plain characters. */
const like = (text: string) => `%${text.replace(/[\\%_]/g, "\\$&")}%`

const COMMON = new Set("a an and are as at be but by did do does for from had has have how i in is it of on or our say said that the their they this to was we were what when where which who why will with you your about me my".split(" "))

/** Turns plain words into safe FTS5 terms. "Quoted words" stay together. */
export function terms(query: string): string[] {
  const phrases = [...query.matchAll(/"([^"]+)"/g)].map((match) => match[1]!.match(/[\p{L}\p{M}\p{N}]+/gu)?.join(" ") ?? "").filter(Boolean)
  const words = query.replace(/"[^"]*"/g, " ").match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
  const useful = words.filter((word) => !COMMON.has(word.toLowerCase()))
  const single = (useful.length || phrases.length ? useful : words).map((word) =>
    // The stemmer knows English only. Other alphabets get their ending cut and match by the beginning of the word.
    /[^\u0000-\u024f]/.test(word) && word.length > 4 ? `"${word.slice(0, -2)}"*` : `"${word}"`)
  return [...new Set([...phrases.map((phrase) => `"${phrase}"`), ...single])]
}

interface Found { rowid: number; parent: string }

/** More matches than this are not looked at. */
const ENOUGH = 5000

/**
 * Best passages first, grouped so that one long meeting cannot fill the page. Without a query: newest first.
 * complete is false when there was more than could be counted.
 */
export function searchPassages(db: DatabaseSync, options: SearchOptions): { groups: Group[]; total: number; complete: boolean } {
  const filters = [`source IN (${options.sources.map(() => "?").join(", ")})`]
  const values: (string | number)[] = [...options.sources]
  const filter = (sql: string, value: string | number | undefined) => { if (value !== undefined) { filters.push(sql); values.push(value) } }
  filter("kind = ?", options.section)
  filter("at >= ?", options.from)
  filter("at < ?", options.to)
  // For dictations the label is the app they were spoken into.
  filter("source = 'dictation' AND label LIKE ? ESCAPE '\\'", options.app && like(options.app))
  const where = filters.join(" AND ")

  const words = terms(options.query ?? "")
  const find = (match: string) => db.prepare(`SELECT rowid, parent FROM passages WHERE passages MATCH ? AND ${where} ORDER BY bm25(passages, 3, 2, 1), at DESC LIMIT ${ENOUGH}`).all(match, ...values) as unknown as Found[]
  const grouped = new Map<string, { rows: number[]; match: string | null; partial: boolean }>()
  let complete = true
  const collect = (rows: Found[], match: string | null, partial: boolean) => {
    complete &&= rows.length < ENOUGH
    const known = new Set(grouped.keys())
    for (const { rowid, parent } of rows) {
      if (known.has(parent)) continue
      const group = grouped.get(parent)
      if (group) group.rows.push(rowid)
      else grouped.set(parent, { rows: [rowid], match, partial })
    }
  }
  if (words.length) {
    const all = words.join(" AND ")
    collect(find(all), all, false)
    // Passages with only some of the words follow, so a query with one wrong word still leads somewhere.
    const any = words.join(" OR ")
    if (words.length > 1 && grouped.size < options.offset + options.limit) collect(find(any), any, true)
  } else if (!options.query?.trim()) {
    // Just looking around: one line per meeting is enough, unless a section was asked for.
    const overview = options.section ? "" : "AND (kind IN ('dictation', 'summary') OR parent NOT IN (SELECT parent FROM passages WHERE kind = 'summary'))"
    collect(db.prepare(`SELECT rowid, parent FROM passages WHERE ${where} ${overview} ORDER BY at DESC, rowid LIMIT ${ENOUGH}`).all(...values) as unknown as Found[], null, false)
  }

  const page = [...grouped].slice(options.offset, options.offset + options.limit)
  const groups = page.flatMap(([parent, { rows, match, partial }]): Group[] => {
    const shown = rows.slice(0, options.perMeeting)
    const marks = shown.map(() => "?").join(", ")
    const columns = "rowid, title, label, text, source, parent, at, kind, lines"
    const found = (match
      ? db.prepare(`SELECT ${columns}, snippet(passages, 2, '', '', '…', 40) AS snippet FROM passages WHERE passages MATCH ? AND rowid IN (${marks})`).all(match, ...shown)
      : db.prepare(`SELECT ${columns}, text AS snippet FROM passages WHERE rowid IN (${marks})`).all(...shown)) as unknown as (Match & { rowid: number })[]
    const matches = shown.flatMap((rowid) => found.filter((row) => row.rowid === rowid))
    return matches[0] ? [{ parent, source: matches[0].source, at: matches[0].at, matches, more: rows.length - shown.length, partial }] : []
  })
  return { groups, total: grouped.size, complete }
}
