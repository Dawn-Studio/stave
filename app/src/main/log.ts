import { appendFileSync, renameSync, statSync } from "node:fs"

const LIMIT = 1_000_000
let file: string | null = null

/** One text file, and the one before it. For finding out what went wrong: never dictated or recorded words. */
export function openLog(path: string) { file = path }

export function log(text: string) {
  if (!file) return console.error(text)
  try {
    if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) > LIMIT) renameSync(file, `${file}.old`)
    appendFileSync(file, `${new Date().toISOString()} ${text}\n`, { mode: 0o600 })
  } catch { /* A full disk must not stop the app as well. */ }
}

export const reason = (error: unknown) => error instanceof Error ? error.message : String(error)
