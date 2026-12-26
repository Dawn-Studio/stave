import { X } from "lucide-react"
import { useEffect, useState, type FormEvent } from "react"
import type { DictionaryEntry } from "@shared/types"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { PageHeader } from "./page"
import { flow } from "./use-flow"

export function DictionaryPage() {
  const [entries, setEntries] = useState<DictionaryEntry[] | null>(null)
  const [write, setWrite] = useState("")
  const [heard, setHeard] = useState("")
  useEffect(() => void flow.listDictionary().then(setEntries), [])

  const add = async (event: FormEvent) => {
    event.preventDefault()
    if (!write.trim()) return
    setEntries(await flow.addDictionary(write, heard || null))
    setWrite("")
    setHeard("")
  }

  return (
    <>
      <PageHeader title="Dictionary" />
      <div className="scroll min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <p className="max-w-[60ch] leading-6 text-muted-foreground">
          Names and terms the speech model should know. If it keeps hearing one wrong, add what it hears and it will be replaced.
        </p>
        <form onSubmit={add} className="mt-4 flex items-end gap-2">
          <label className="flex-1 space-y-1.5"><span className="text-xs font-medium">Write</span>
            <Input value={write} onChange={(event) => setWrite(event.target.value)} placeholder="useAuth" spellCheck={false} /></label>
          <label className="flex-1 space-y-1.5"><span className="text-xs font-medium">When it hears (optional)</span>
            <Input value={heard} onChange={(event) => setHeard(event.target.value)} placeholder="use auth" spellCheck={false} /></label>
          <Button type="submit" disabled={!write.trim()}>Add</Button>
        </form>
        {entries?.length === 0 && <p className="mt-8 text-muted-foreground">Nothing here yet. Names of people and products are a good start.</p>}
        <ul className="mt-6 border-t empty:hidden">
          {entries?.map((entry) => (
            <li key={entry.id} className="group flex min-h-10 items-center gap-3 border-b py-2">
              <span className="min-w-0 font-medium break-words">{entry.write}</span>
              {entry.heard && <span className="min-w-0 break-words text-muted-foreground">instead of “{entry.heard}”</span>}
              <Button size="icon-xs" variant="ghost" aria-label={`Remove ${entry.write}`} className="ml-auto shrink-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                onClick={async () => setEntries(await flow.removeDictionary(entry.id))}><X /></Button>
            </li>
          ))}
        </ul>
      </div>
    </>
  )
}
