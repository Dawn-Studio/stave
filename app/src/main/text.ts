import type { DictionaryEntry, Settings } from "@shared/types"

// Sounds only, never real words. Whole tokens, so "umbrella" and "UM" (an acronym) are safe.
const FILLER = /(^|\s)(?:[Uu]+m+|[Uu]+h+m*|[Ee]+rm+|[Hh]+m{2,}|[Ээ]+м+|[Мм]м{2,})([,.…!?]*)(?=\s|$)/g

/** Marks the place of a removed filler, so that nothing else is touched. */
const GAP = "\0"

export function removeFillers(text: string): string {
  const result = text.replace(FILLER, (_match, _space, punctuation: string) => GAP + (/[.!?]/.test(punctuation) ? punctuation.replace(/[,…]/g, "") : ""))
  if (result === text) return text
  return result
    // Nothing is left of a sentence that was only a filler.
    .replace(/(^|[.!?])(?:\0[.!?]*)+/g, `$1${GAP}`)
    .replace(/,(?=\0[.!?])/g, "")
    // A sentence that started with a filler needs a new capital letter.
    .replace(/(^|[.!?])(\0\s*)(\p{Ll})/gu, (_match, end: string, gap: string, letter: string) => end + gap + letter.toUpperCase())
    .replaceAll(GAP, "")
    .trim()
}

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

function wholeWords(words: string): RegExp {
  const pattern = words.trim().split(/\s+/).map(escape).join("\\s+")
  return new RegExp(`(?<![\\p{L}\\p{N}_])${pattern}(?![\\p{L}\\p{N}_])`, "giu")
}

/** In capitals these are something else, but nobody wants "send it to us" to become "send IT to US". */
const ORDINARY = new Set("all am an and any are as at be but by can did do few for go had has he her him his how if in is it its let may me my new no not now of off on one or our out own per put see set she so the to too two up us use via was way we who why yes you".split(" "))

/** "tRPC", "Next.js" or "TanStack Router" have one right spelling. "Linear" may just be the word "linear". */
const hasDistinctSpelling = (term: string) => !ORDINARY.has(term.toLowerCase()) && /\p{Ll}\p{Lu}|\p{Lu}{2}|[\p{N}._\-/@#+]/u.test(term)

/** Prepares the dictionary once, for texts of any number: a long meeting has thousands of lines. */
export function dictionaryReplacer(entries: Pick<DictionaryEntry, "write" | "heard">[]): (text: string) => string {
  // Longest first, so "use auth hook" wins over "use auth".
  const ordered = [...entries].sort((a, b) => (b.heard ?? b.write).length - (a.heard ?? a.write).length)
  const steps = [
    ...ordered.flatMap(({ heard, write }) => heard ? [{ find: wholeWords(heard), write }] : []),
    ...ordered.filter(({ write }) => hasDistinctSpelling(write)).map(({ write }) => ({ find: wholeWords(write), write })),
  ]
  return (text) => steps.reduce((result, { find, write }) => result.replace(find, () => write), text)
}

export function processTranscript(
  raw: string,
  settings: Pick<Settings, "removeFillers">,
  entries: Pick<DictionaryEntry, "write" | "heard">[],
): string {
  return dictionaryReplacer(entries)(settings.removeFillers ? removeFillers(raw) : raw)
}
