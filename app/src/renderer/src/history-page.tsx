import { Copy, Mic, Play, RotateCcw, Square, Trash2 } from "lucide-react"
import { useCallback, useDeferredValue, useEffect, useRef, useState } from "react"
import { flushSync } from "react-dom"
import { toast } from "sonner"
import type { Dictation, Settings, Stats } from "@shared/types"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { Chip, PageHeader } from "./page"
import { flow } from "./use-flow"

const PAGE = 100

const PROBLEMS: Record<Exclude<Dictation["outcome"], "ok">, string> = {
  noSpeech: "No speech heard",
  microphoneSilent: "The microphone was silent",
  failed: "Not transcribed yet",
  cancelled: "Cancelled. Kept for a day",
}

const NOT_INSERTED = new Set<Dictation["result"]>(["unread", "interrupted", "copied", "targetChanged"])

const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" })
const day = new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" })

function dayLabel(timestamp: number) {
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(timestamp).setHours(0, 0, 0, 0)) / 86_400_000)
  return days === 0 ? "Today" : days === 1 ? "Yesterday" : day.format(timestamp)
}

const duration = (seconds: number) => (seconds < 60 ? `${Math.max(1, Math.round(seconds))} s` : `${Math.floor(seconds / 60)} min ${Math.round(seconds % 60)} s`)

export function HistoryPage({ settings }: { settings: Settings }) {
  const [query, setQuery] = useState("")
  const search = useDeferredValue(query)
  const [limit, setLimit] = useState(PAGE)
  const [items, setItems] = useState<Dictation[] | null>(null)
  const [stats, setStats] = useState<Stats | null>(null)
  const [playing, setPlaying] = useState<string | null>(null)
  const audio = useRef<HTMLAudioElement | null>(null)

  useEffect(() => {
    let current = true
    const load = () => void Promise.all([flow.listDictations(search, limit), flow.getStats()]).then(([list, totals]) => {
      if (!current) return
      setItems(list)
      setStats(totals)
    })
    load()
    const stop = flow.onDictationsChanged(load)
    return () => { current = false; stop() }
  }, [search, limit])

  useEffect(() => () => audio.current?.pause(), [])
  const togglePlay = useCallback((id: string) => {
    audio.current?.pause()
    if (playing === id) return setPlaying(null)
    const next = new Audio(`flow-audio://${id}`)
    next.onended = () => setPlaying(null)
    audio.current = next
    setPlaying(id)
    next.play().catch(() => { setPlaying(null); toast.error("The recording could not be played") })
  }, [playing])

  return (
    <TooltipProvider delayDuration={400}>
      <PageHeader title="History">
        {stats && stats.count > 0 && (
          <p className="mr-2 text-xs whitespace-nowrap text-muted-foreground tabular-nums max-[860px]:hidden">
            {stats.words.toLocaleString()} words in 7 days{stats.medianMs !== null && `, ${Math.round(stats.medianMs)} ms typical wait`}
          </p>
        )}
        <Input type="search" aria-label="Search history" placeholder="Search" value={query} onChange={(event) => setQuery(event.target.value)} className="w-48" />
      </PageHeader>
      <div className="scroll min-h-0 flex-1 overflow-y-auto">
        {items?.length === 0 && (
          <div className="grid-lines flex h-full flex-col items-center justify-center gap-4 px-8 text-center text-muted-foreground">
            <Mic className="size-6 text-foreground" />
            <p>{search ? `Nothing matches “${search}”.` : `Click into any text field, ${settings.activation} ${settings.hotkeys.map((hotkey) => hotkey.label).join(" or ")} and speak.`}</p>
          </div>
        )}
        {items?.map((item, index) => {
          const label = dayLabel(item.createdAt)
          const previous = items[index - 1]
          return (
            <div key={item.id} className="[contain-intrinsic-size:auto_76px] [content-visibility:auto]">
              {(!previous || dayLabel(previous.createdAt) !== label) && <h2 className="px-6 pt-6 pb-2 font-heading text-base leading-6 font-bold">{label}</h2>}
              <Row item={item} playing={playing === item.id} onPlay={togglePlay} />
            </div>
          )
        })}
        {items?.length === limit && (
          <div className="p-4 text-center"><Button variant="ghost" size="sm" onClick={() => setLimit(limit + PAGE)}>Show older</Button></div>
        )}
      </div>
    </TooltipProvider>
  )
}

const focusDelete = (within: Element | null | undefined) => within?.querySelector<HTMLElement>('[aria-label="Delete"]')?.focus()

function Row({ item, playing, onPlay }: { item: Dictation; playing: boolean; onPlay: (id: string) => void }) {
  const [showRaw, setShowRaw] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const row = useRef<HTMLElement>(null)
  const changed = item.raw !== item.text
  const unfinished = item.outcome === "failed" || item.outcome === "cancelled"
  return (
    <article ref={row} className="group flex gap-4 border-b px-6 py-3.5 hover:bg-secondary/50" onMouseLeave={() => setConfirming(false)}>
      <time className="w-16 shrink-0 pt-px whitespace-nowrap text-xs leading-5 text-muted-foreground tabular-nums">{time.format(item.createdAt)}</time>
      <div className="min-w-0 flex-1">
        {item.outcome === "ok"
          ? <p className="selectable leading-5 break-words whitespace-pre-wrap">{showRaw ? item.raw : item.text}</p>
          : <p className="leading-5 break-words text-muted-foreground">{PROBLEMS[item.outcome]}{item.message && `: ${item.message}`}</p>}
        <div className="mt-2 flex items-center gap-3 text-xs text-muted-foreground tabular-nums">
          <Chip label={item.app ?? "Recording"}>{duration(item.seconds)}</Chip>
          {item.totalMs !== null && <span>{Math.round(item.totalMs)} ms</span>}
          {item.result && NOT_INSERTED.has(item.result) && <span>Not inserted</span>}
          {changed && <button className="underline-offset-2 hover:underline focus-visible:underline" onClick={() => setShowRaw(!showRaw)}>{showRaw ? "Show final" : "Show exact words"}</button>}
        </div>
        {unfinished && item.hasAudio && (
          <Button size="sm" variant="outline" className="mt-2" onClick={() => void flow.retry(item.id)}><RotateCcw />{item.outcome === "cancelled" ? "Transcribe" : "Transcribe again"}</Button>
        )}
      </div>
      <div className={`flex shrink-0 items-start gap-0.5 ${playing ? "" : "opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"}`}>
        {confirming ? (
          <Button size="xs" variant="destructive" autoFocus onBlur={() => setConfirming(false)} onKeyDown={(event) => { if (event.key === "Escape") { flushSync(() => setConfirming(false)); focusDelete(row.current) } }} onClick={(event) => {
            // Clicked with the keyboard: go on from the next row, not from the top of the window.
            if (event.detail === 0) focusDelete(row.current?.parentElement?.nextElementSibling ?? row.current?.parentElement?.previousElementSibling)
            void flow.removeDictation(item.id)
          }}>Delete</Button>
        ) : (
          <>
            {item.hasAudio && <Action label={playing ? "Stop" : "Play"} icon={playing ? Square : Play} onClick={() => onPlay(item.id)} />}
            {item.hasAudio && !unfinished && <Action label="Transcribe again" icon={RotateCcw} onClick={() => { void flow.retry(item.id); toast("Transcribing again") }} />}
            {item.text && <Action label="Copy" icon={Copy} onClick={() => { void flow.copy(showRaw ? item.raw : item.text); toast("Copied") }} />}
            <Action label="Delete" icon={Trash2} onClick={() => setConfirming(true)} />
          </>
        )}
      </div>
    </article>
  )
}

function Action({ label, icon: Icon, onClick }: { label: string; icon: typeof Copy; onClick: () => void }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button size="icon-xs" variant="ghost" aria-label={label} onClick={onClick}><Icon /></Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}
