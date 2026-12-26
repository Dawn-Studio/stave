import type { DictionaryEntry, Settings } from "@shared/types"

// Sounds only, never real words. Whole tokens, so "umbrella" and "UM" (an acronym) are safe.
const FILLER = /(^|\s)(?:[Uu]+m+|[Uu]+h+m*|[Ee]+rm+|[Hh]+m{2,}|[Ээ]+м+|[Мм]м{2,})([,.…!?]*)(?=\s|$)/g

export function removeFillers(text: string): string {
  let removed = false
  const result = text.replace(FILLER, (_match, _space, punctuation: string) => {
    removed = true
    return /[.!?]/.test(punctuation) ? punctuation.replace(/[,…]/g, "") : ""
  })
  if (!removed) return text
  return result
    .replace(/^[\s,.…!?]+/, "")
    .replace(/,(?=[.!?])/g, "")
    // A sentence that started with a filler needs a new capital letter.
    .replace(/(^|[.!?]\s+)(\p{Ll})/gu, (_match, start: string, letter: string) => start + letter.toUpperCase())
    .trim()
}

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

function replaceWords(text: string, find: string, write: string): string {
  const pattern = find.trim().split(/\s+/).map(escape).join("\\s+")
  return text.replace(new RegExp(`(?<![\\p{L}\\p{N}_])${pattern}(?![\\p{L}\\p{N}_])`, "giu"), () => write)
}

/** "tRPC", "Next.js" or "TanStack Router" have one right spelling. "Linear" may just be the word "linear". */
const hasDistinctSpelling = (term: string) => /\p{Ll}\p{Lu}|\p{Lu}{2}|[\p{N}._\-/@#+]/u.test(term)

export function applyDictionary(text: string, entries: Pick<DictionaryEntry, "write" | "heard">[]): string {
  // Longest first, so "use auth hook" wins over "use auth".
  const ordered = [...entries].sort((a, b) => (b.heard ?? b.write).length - (a.heard ?? a.write).length)
  let result = text
  for (const entry of ordered) if (entry.heard) result = replaceWords(result, entry.heard, entry.write)
  for (const entry of ordered) if (hasDistinctSpelling(entry.write)) result = replaceWords(result, entry.write, entry.write)
  return result
}

export function processTranscript(
  raw: string,
  settings: Pick<Settings, "removeFillers">,
  entries: Pick<DictionaryEntry, "write" | "heard">[],
): string {
  return applyDictionary(settings.removeFillers ? removeFillers(raw) : raw, entries)
}
