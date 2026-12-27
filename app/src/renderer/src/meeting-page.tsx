import { ArrowLeft, Copy, FolderOpen, Pause, PenLine, Play, RotateCcw, Trash2 } from "lucide-react"
import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { cn } from "cn"
import { toast } from "sonner"
import { clock, notePoints, speakerName } from "@shared/format"
import type { Meeting, MeetingDetail, NotePoint } from "@shared/types"
import { Button, ButtonCell } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Bullet, Chip, Header, Section } from "./page"
import { flow } from "./use-flow"

export const when = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })

/** What a search matched in the transcript: the words, and the line where the part with them begins. */
export interface Found { line: number; text: string }

export function MeetingPage({ id, found, onBack }: { id: string; found?: Found; onBack: () => void }) {
  const [meeting, setMeeting] = useState<MeetingDetail | null>(null)
  const [tab, setTab] = useState<"notes" | "transcript">(found ? "transcript" : "notes")
  const [title, setTitle] = useState<string | null>(null)
  const [progress, setProgress] = useState(0)
  const [target, setTarget] = useState<number | null>(null)
  const [confirming, setConfirming] = useState(false)
  const player = usePlayer(id)

  useEffect(() => {
    let current = true
    const load = () => void flow.getMeeting(id).then((next) => { if (!current) return; if (next) setMeeting(next); else onBack() })
    load()
    const stops = [flow.onMeetings(load), flow.onMeetingProgress((update) => { if (update.id === id) setProgress(update.value) })]
    return () => { current = false; stops.forEach((stop) => stop()) }
  }, [id])
  const loaded = meeting !== null
  useEffect(() => {
    if (!found || !meeting) return
    const at = meeting.lines.findIndex((line, index) => index >= found.line - 1 && line.text.toLowerCase().includes(found.text.trim().toLowerCase()))
    setTarget(at < 0 ? found.line : at + 1)
  }, [loaded])
  useEffect(() => { if (tab === "transcript" && target !== null) document.getElementById(`line-${target}`)?.focus() }, [tab, target])
  const show = useCallback((line: number) => { setTarget(line); setTab("transcript") }, [])

  if (!meeting) return null
  const { hasAudio } = meeting
  const busy = meeting.state === "processing" || meeting.notesState === "writing"
  return (
    <>
      <Header>
        <h1 className="sr-only">{meeting.title}</h1>
        <Button size="icon" variant="outline" aria-label="Back to meetings" className="no-drag" onClick={onBack}><ArrowLeft /></Button>
        <input
          aria-label="Title" value={title ?? meeting.title} onChange={(event) => setTitle(event.target.value)} spellCheck={false}
          onBlur={() => { if (title !== null) void flow.updateMeeting(id, { title }).then(() => setTitle(null)) }}
          onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur() }}
          className="no-drag h-9 min-w-0 flex-1 truncate bg-transparent px-1 font-heading text-[24px] font-bold tracking-[-0.02em] outline-none focus-visible:shadow-[0_2px_0_var(--ring)]"
        />
        <div className="no-drag flex h-9 items-center gap-0.5">
          <Button size="sm" variant="ghost" disabled={!meeting.notes} onClick={() => void flow.copyNotes(id).then(() => toast("Notes copied"))}><Copy />Copy notes</Button>
          <Button size="icon-sm" variant="ghost" aria-label="Show files in Finder" title="Show files in Finder" onClick={() => void flow.showMeeting(id)}><FolderOpen /></Button>
          {confirming
            ? <Button size="sm" variant="destructive" onBlur={() => setConfirming(false)} autoFocus onClick={() => void flow.removeMeeting(id)}>Delete meeting</Button>
            : <Button size="icon-sm" variant="ghost" aria-label="Delete" title="Delete" disabled={busy} onClick={() => setConfirming(true)}><Trash2 /></Button>}
        </div>
      </Header>
      <div className="flex h-11 shrink-0 items-center gap-5 border-b px-6">
        {(["notes", "transcript"] as const).map((name) => (
          <button key={name} aria-pressed={tab === name} onClick={() => setTab(name)} className="h-full border-y-2 border-transparent font-medium text-muted-foreground capitalize -outline-offset-4 outline-ring focus-visible:outline-2 aria-pressed:border-b-primary aria-pressed:text-foreground">{name}</button>
        ))}
        <Chip className="ml-auto" label={when.format(meeting.startedAt)}>{clock(meeting.seconds)}</Chip>
      </div>
      <div className="scroll min-h-0 flex-1 overflow-y-auto px-6 pt-5 pb-8">
        {meeting.message && <p role="status" className="mb-4 bg-secondary px-4 py-3">{meeting.message}</p>}
        {meeting.state === "processing" && <p className="text-muted-foreground tabular-nums"><span role="status">Transcribing on this Mac</span>, {Math.round(progress * 100)}%</p>}
        {meeting.state === "failed" && <Button variant="outline" size="sm" onClick={() => void flow.transcribeMeeting(id)}><RotateCcw />Transcribe again</Button>}
        {meeting.state === "ready" && (tab === "notes" ? <Notes meeting={meeting} onSource={show} /> : <Transcript meeting={meeting} target={target} onPlay={hasAudio ? player.playFrom : undefined} />)}
      </div>
      {hasAudio && meeting.state === "ready" && (
        <footer className="flex h-14 shrink-0 items-center gap-3 border-t px-6">
          <Button size="icon-sm" variant="ghost" aria-label={player.playing ? "Pause" : "Play"} onClick={player.toggle}>{player.playing ? <Pause /> : <Play />}</Button>
          <input type="range" aria-label="Position" aria-valuetext={clock(player.time)} min={0} max={meeting.seconds} step={1} value={player.time} onChange={(event) => player.seek(Number(event.target.value))} style={{ "--done": `${(player.time / Math.max(1, meeting.seconds)) * 100}%` } as React.CSSProperties} className="slider flex-1" />
          <span className="text-xs text-muted-foreground tabular-nums">{clock(player.time)} / {clock(meeting.seconds)}</span>
        </footer>
      )}
    </>
  )
}

const Notes = memo(function Notes({ meeting, onSource }: { meeting: MeetingDetail; onSource: (line: number) => void }) {
  const { notes } = meeting
  if (meeting.notesState === "writing") return <p role="status" className="text-muted-foreground">Claude is writing the notes.</p>
  // The main process finds a point by its place in this order.
  const points = notes ? notePoints(notes) : []
  const button = meeting.lines.length > 0 && (
    <Button variant={notes ? "outline" : "default"} title={notes ? "The notes from before are kept in the meeting's folder" : undefined} onClick={() => void flow.writeNotes(meeting.id)}>{notes ? <><PenLine />Write again</> : <>Write notes with Claude<ButtonCell><PenLine /></ButtonCell></>}</Button>
  )
  const list = (title: string, items: NotePoint[], render = (item: NotePoint): React.ReactNode => item.text) => items.length > 0 && (
    <Section key={title} title={title} className="border-t">
      <ul className="space-y-2.5 py-3">
        {items.map((item, index) => (
          <li key={index} className="flex gap-3 leading-6">
            <Bullet />
            <Editable className="min-w-0 flex-1" text={item.text} onSave={(text) => flow.correctNote(meeting.id, points.indexOf(item), text)}>{render(item)}</Editable>
            {item.lines[0] === undefined
              ? <span className="text-xs leading-6 text-muted-foreground">No source, check this</span>
              : <Source seconds={meeting.lines[item.lines[0] - 1]?.start ?? 0} onClick={() => onSource(item.lines[0]!)} />}
          </li>
        ))}
      </ul>
    </Section>
  )
  return (
    <div>
      {meeting.notesState === "failed" && <p role="status" className="mb-4 bg-secondary px-4 py-3">The notes could not be written. {meeting.notesMessage}</p>}
      {notes && (
        <div className="selectable">
          <Editable className="mb-6 block max-w-[68ch] text-base leading-[26px]" text={notes.summary} onSave={(text) => flow.correctNote(meeting.id, null, text)} />
          {list("Next steps", notes.nextSteps, (item) => { const step = item as (typeof notes.nextSteps)[number]; return <>{step.owner && <strong className="font-semibold">{step.owner}: </strong>}{step.text}{step.due && <span className="text-muted-foreground">, {step.due}</span>}</> })}
          {list("Decisions", notes.decisions)}
          {list("Open questions", notes.questions)}
          {notes.topics.map((topic) => list(topic.heading, topic.points))}
        </div>
      )}
      <Section title="My notes" className="border-t"><MyNotes meeting={meeting} rows={3} className="my-3" /></Section>
      <div className="border-t pt-6">{button}</div>
    </div>
  )
})

function Source({ seconds, onClick }: { seconds: number; onClick: () => void }) {
  return (
    <button
      onClick={onClick} aria-label={`${clock(seconds)}, show in transcript`} title="Show in transcript"
      className="self-start text-xs leading-6 text-muted-foreground tabular-nums underline-offset-2 outline-ring hover:underline focus-visible:outline-2"
    >{clock(seconds)}</button>
  )
}

/** Notes you type yourself, during the meeting and after it. Saved with every change. */
export function MyNotes({ meeting, rows = 7, className }: { meeting: Meeting; rows?: number; className?: string }) {
  const [notes, setNotes] = useState(meeting.myNotes)
  return (
    <textarea
      aria-label="My notes" value={notes} rows={rows} placeholder="Notes for yourself. Claude uses them to decide what matters."
      onChange={(event) => { setNotes(event.target.value); void flow.updateMeeting(meeting.id, { myNotes: event.target.value }) }}
      className={cn("block field-sizing-content w-full resize-none rounded-md bg-secondary px-4 py-3 leading-6 text-secondary-foreground shadow-frame outline-offset-4 outline-ring placeholder:text-muted-foreground focus-visible:outline-2", className)}
      style={{ minHeight: `${rows * 1.5 + 1.5}rem` }}
    />
  )
}

/** Text with a pencil next to it. Enter or clicking elsewhere saves, Esc leaves it as it was. */
function Editable({ text, onSave, className, children }: { text: string; onSave: (text: string) => Promise<void>; className?: string; children?: ReactNode }) {
  const [draft, setDraft] = useState<string | null>(null)
  if (draft === null) {
    return (
      <span className={cn("group/edit selectable", className)}>
        {children ?? text}
        {/* Takes no room, so that a line does not break for a pencil that is not visible. */}
        {"\u2060"}<span className="inline-block w-0 whitespace-nowrap">
          <Button size="icon-xs" variant="ghost" aria-label={`Correct “${text.slice(0, 60)}”`} title="Correct" onClick={() => setDraft(text)} className="-my-1 ml-1 align-middle opacity-0 group-hover/edit:opacity-100 focus-visible:opacity-100"><PenLine /></Button>
        </span>
      </span>
    )
  }
  return (
    <textarea
      autoFocus aria-label="Correct the text" value={draft} onChange={(event) => setDraft(event.target.value)}
      onBlur={() => { if (draft.trim() && draft !== text) void onSave(draft); setDraft(null) }}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); event.currentTarget.blur() }
        if (event.key === "Escape") setDraft(null)
      }}
      className={cn("field-sizing-content resize-none rounded-sm bg-secondary text-secondary-foreground outline-2 outline-offset-4 outline-ring", className, "w-full")}
    />
  )
}

const Transcript = memo(function Transcript({ meeting, target, onPlay }: { meeting: MeetingDetail; target: number | null; onPlay?: (seconds: number) => void }) {
  const speakers = [...new Set(meeting.lines.map((line) => line.speaker))]
  return (
    <div className="max-w-[72ch]">
      <div className="mb-5 flex flex-wrap gap-2">
        {speakers.map((id) => (
          <Input
            key={id} aria-label={`Name of ${speakerName(meeting, id)}`} defaultValue={meeting.speakers[id] ?? ""} placeholder={id === "me" ? "Me" : `Speaker ${id}`} className="w-36"
            onBlur={(event) => { const name = event.target.value.trim(); if (name !== (meeting.speakers[id] ?? "")) void flow.updateMeeting(meeting.id, { speakers: { ...meeting.speakers, [id]: name } }) }}
            onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur() }}
          />
        ))}
      </div>
      {meeting.lines.map((line, index) => (
        <div
          key={index} id={`line-${index + 1}`} tabIndex={-1} aria-current={target === index + 1 || undefined}
          className="-mx-3 flex scroll-my-[35vh] gap-4 border-l-3 border-transparent px-3 py-2 outline-none [contain-intrinsic-size:auto_64px] [content-visibility:auto] aria-current:border-primary aria-current:bg-accent aria-current:text-accent-foreground"
        >
          <button disabled={!onPlay} onClick={() => onPlay?.(line.start)} aria-label={`${clock(line.start)}, play from here`} className="h-6 shrink-0 text-xs leading-6 text-muted-foreground tabular-nums underline-offset-2 outline-ring enabled:hover:underline focus-visible:outline-2">{clock(line.start)}</button>
          <div className="min-w-0 flex-1">
            <p className="leading-6 font-semibold">{speakerName(meeting, line.speaker)}</p>
            <Editable className="block leading-6" text={line.text} onSave={(text) => flow.correctLine(meeting.id, index, text)} />
          </div>
        </div>
      ))}
    </div>
  )
})

/** The file keeps me on the left and the others on the right; playback mixes both into the middle. */
function usePlayer(id: string) {
  const audio = useRef<HTMLAudioElement | null>(null)
  const context = useRef<AudioContext | null>(null)
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  useEffect(() => () => { audio.current?.pause(); void context.current?.close() }, [])
  const element = useCallback(() => {
    if (!audio.current) {
      const next = new Audio()
      next.crossOrigin = "anonymous"
      next.src = `flow-audio://${id}`
      next.ontimeupdate = () => setTime(next.currentTime)
      next.onplay = () => setPlaying(true)
      next.onpause = () => setPlaying(false)
      context.current = new AudioContext()
      const mono = new GainNode(context.current, { channelCount: 1, channelCountMode: "explicit" })
      context.current.createMediaElementSource(next).connect(mono).connect(context.current.destination)
      audio.current = next
    }
    return audio.current
  }, [id])
  const play = useCallback(() => element().play().catch(() => toast.error("The recording could not be played")), [element])
  // The same function every time, so that the transcript is not drawn again while it plays.
  const playFrom = useCallback((seconds: number) => { element().currentTime = seconds; void play() }, [element, play])
  return {
    playing, time, playFrom,
    toggle: () => { if (playing) element().pause(); else void play() },
    seek: (seconds: number) => { element().currentTime = seconds; setTime(seconds) },
  }
}
