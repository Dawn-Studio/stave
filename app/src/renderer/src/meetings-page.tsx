import { ArrowLeft, ArrowUpRight, Circle, Copy, FolderOpen, Pause, PenLine, Play, RotateCcw, Trash2 } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import type { HelperStatus, Meeting, MeetingDetail, MeetingLevel, NotePoint } from "@shared/types"
import { Button, ButtonCell } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Bullet, Chip, Header, PageHeader, Section } from "./page"
import { flow } from "./use-flow"

const when = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })
const clock = (seconds: number) => {
  const total = Math.max(0, Math.floor(seconds))
  const short = `${String(Math.floor(total / 60) % 60).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`
  return total >= 3600 ? `${Math.floor(total / 3600)}:${short}` : short
}
const speakerName = (meeting: Meeting, id: string) => meeting.speakers[id] || (id === "me" ? "Me" : `Speaker ${id}`)

export function MeetingsPage({ status }: { status: HelperStatus }) {
  const [query, setQuery] = useState("")
  const [meetings, setMeetings] = useState<Meeting[] | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  useEffect(() => {
    let current = true
    const load = () => void flow.listMeetings(query).then((list) => { if (current) setMeetings(list) })
    load()
    const stop = flow.onMeetings(load)
    return () => { current = false; stop() }
  }, [query])

  if (open) return <Detail key={open} id={open} onBack={() => setOpen(null)} />
  const recording = meetings?.find((meeting) => meeting.state === "recording")
  return (
    <>
      <PageHeader title="Meetings">
        <Input type="search" aria-label="Search meetings" placeholder="Search" value={query} onChange={(event) => setQuery(event.target.value)} className="w-48" />
        {!recording && <Button disabled={status.microphone !== "granted"} onClick={() => void flow.startMeeting()}>Record meeting<ButtonCell><Circle className="fill-current" /></ButtonCell></Button>}
      </PageHeader>
      <div className="scroll min-h-0 flex-1 overflow-y-auto">
        {status.running && status.systemAudio !== "granted" && (
          <div className="flex items-center gap-4 border-b bg-secondary px-6 py-3">
            <p className="flex-1">Allow system audio, or only your own voice is recorded.</p>
            <Button size="sm" onClick={() => void flow.requestPermission("systemAudio")}>{status.systemAudio === "denied" ? "Open System Settings" : "Allow system audio"}<ButtonCell><ArrowUpRight /></ButtonCell></Button>
          </div>
        )}
        {recording && <Recording meeting={recording} />}
        {meetings?.length === 0 && (
          <div className="grid-lines flex h-full items-center justify-center px-8 text-center leading-6 text-muted-foreground">
            <p className="max-w-[46ch]">{query ? `Nothing matches “${query}”.` : "Works with any call app: your microphone and the sound of this Mac are recorded as two tracks. Tell everyone you are recording first."}</p>
          </div>
        )}
        {meetings?.filter((meeting) => meeting !== recording).map((meeting) => (
          <button key={meeting.id} onClick={() => setOpen(meeting.id)} className="flex w-full items-center gap-4 border-b px-6 py-4 text-left outline-none hover:bg-secondary/50 focus-visible:bg-secondary">
            <span className="min-w-0 flex-1 truncate font-semibold">{meeting.title}</span>
            <StateText meeting={meeting} />
            <Chip label={when.format(meeting.startedAt)}>{clock(meeting.seconds)}</Chip>
          </button>
        ))}
      </div>
    </>
  )
}

function StateText({ meeting }: { meeting: Meeting }) {
  const text = meeting.state === "processing" ? "Transcribing" : meeting.state === "failed" ? "Failed" : meeting.notesState === "writing" ? "Writing notes" : null
  return text && <span className="text-xs text-muted-foreground">{text}</span>
}

function Recording({ meeting }: { meeting: Meeting }) {
  const [now, setNow] = useState(Date.now)
  const [notes, setNotes] = useState(meeting.myNotes)
  const [level, setLevel] = useState<MeetingLevel>({ mic: 0, system: 0 })
  const [heard, setHeard] = useState({ mic: false, system: false })
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer) }, [])
  useEffect(() => flow.onMeetingLevel((next) => {
    setLevel(next)
    setHeard((before) => ({ mic: before.mic || next.mic > 0.002, system: before.system || next.system > 0.002 }))
  }), [])
  const seconds = (now - meeting.startedAt) / 1000
  return (
    <section className="border-b px-6 py-6">
      <div className="flex items-center gap-5">
        <span className="size-2.5 bg-red-500" aria-hidden />
        <span className="font-heading text-[30px] leading-[38px] font-bold tracking-[-0.02em] tabular-nums">{clock(seconds)}</span>
        <Meter label="You" level={level.mic} />
        <Meter label="Others" level={level.system} />
        <Button size="sm" variant="destructive" className="ml-auto" onClick={() => void flow.stopMeeting()}>Stop</Button>
      </div>
      {meeting.message && <p className="mt-3">{meeting.message}</p>}
      {seconds > 20 && !heard.system && !meeting.message && <p className="mt-3">Nothing heard from the others yet. If someone is talking, check the system audio permission.</p>}
      {seconds > 20 && !heard.mic && <p className="mt-3">Your microphone is silent. Check the microphone in Settings.</p>}
      <textarea
        aria-label="My notes" value={notes} rows={7} placeholder="Notes for yourself. Claude uses them to decide what matters."
        onChange={(event) => { setNotes(event.target.value); void flow.updateMeeting(meeting.id, { myNotes: event.target.value }) }}
        className="mt-5 block w-full resize-none rounded-md bg-secondary px-4 py-3 leading-6 shadow-frame outline-offset-4 outline-ring placeholder:text-muted-foreground focus-visible:outline-2"
      />
    </section>
  )
}

function Meter({ label, level }: { label: string; level: number }) {
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      {label}
      <span className="h-1.5 w-20 overflow-hidden bg-accent"><span className="block h-full origin-left bg-primary transition-transform duration-150" style={{ transform: `scaleX(${Math.min(1, Math.sqrt(level) * 2.2)})` }} /></span>
    </div>
  )
}

function Detail({ id, onBack }: { id: string; onBack: () => void }) {
  const [meeting, setMeeting] = useState<MeetingDetail | null>(null)
  const [tab, setTab] = useState<"notes" | "transcript">("notes")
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
  useEffect(() => { if (tab === "transcript" && target !== null) document.getElementById(`line-${target}`)?.scrollIntoView({ block: "center" }) }, [tab, target])

  if (!meeting) return null
  const show = (line: number) => { setTarget(line); setTab("transcript") }
  const busy = meeting.state === "processing" || meeting.notesState === "writing"
  return (
    <>
      <Header>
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
          <button key={name} aria-pressed={tab === name} onClick={() => setTab(name)} className="h-full border-y-2 border-transparent font-medium text-muted-foreground capitalize outline-none focus-visible:text-foreground aria-pressed:border-b-primary aria-pressed:text-foreground">{name}</button>
        ))}
        <Chip className="ml-auto" label={when.format(meeting.startedAt)}>{clock(meeting.seconds)}</Chip>
      </div>
      <div className="scroll min-h-0 flex-1 overflow-y-auto px-6 pt-5 pb-8">
        {meeting.message && <p className="mb-4 bg-secondary px-4 py-3">{meeting.message}</p>}
        {meeting.state === "processing" && <p className="text-muted-foreground tabular-nums">Transcribing on this Mac, {Math.round(progress * 100)}%</p>}
        {meeting.state === "failed" && <Button variant="outline" size="sm" onClick={() => void flow.transcribeMeeting(id)}><RotateCcw />Transcribe again</Button>}
        {meeting.state === "ready" && (tab === "notes" ? <Notes meeting={meeting} onSource={show} /> : <Transcript meeting={meeting} target={target} onPlay={meeting.hasAudio ? player.playFrom : undefined} />)}
      </div>
      {meeting.hasAudio && meeting.state === "ready" && (
        <footer className="flex h-14 shrink-0 items-center gap-3 border-t px-6">
          <Button size="icon-sm" variant="ghost" aria-label={player.playing ? "Pause" : "Play"} onClick={player.toggle}>{player.playing ? <Pause /> : <Play />}</Button>
          <input type="range" aria-label="Position" min={0} max={meeting.seconds} step={1} value={player.time} onChange={(event) => player.seek(Number(event.target.value))} style={{ "--done": `${(player.time / Math.max(1, meeting.seconds)) * 100}%` } as React.CSSProperties} className="slider flex-1" />
          <span className="text-xs text-muted-foreground tabular-nums">{clock(player.time)} / {clock(meeting.seconds)}</span>
        </footer>
      )}
    </>
  )
}

function Notes({ meeting, onSource }: { meeting: MeetingDetail; onSource: (line: number) => void }) {
  const { notes } = meeting
  if (meeting.notesState === "writing") return <p className="text-muted-foreground">Claude is writing the notes.</p>
  const button = meeting.lines.length > 0 && (
    <Button variant={notes ? "outline" : "default"} onClick={() => void flow.writeNotes(meeting.id)}>{notes ? <><PenLine />Write again</> : <>Write notes with Claude<ButtonCell><PenLine /></ButtonCell></>}</Button>
  )
  const list = (title: string, items: NotePoint[], render = (item: NotePoint): React.ReactNode => item.text) => items.length > 0 && (
    <Section key={title} title={title} className="border-t">
      <ul className="space-y-2.5 py-3">
        {items.map((item, index) => (
          <li key={index} className="flex gap-3 leading-6">
            <Bullet />
            <span className="min-w-0 flex-1">{render(item)}</span>
            {item.lines[0] === undefined
              ? <span className="text-xs leading-6 text-muted-foreground">No source, check this</span>
              : <button onClick={() => onSource(item.lines[0]!)} className="self-start text-xs leading-6 text-muted-foreground tabular-nums underline-offset-2 hover:underline focus-visible:underline" aria-label="Show in transcript">{clock(meeting.lines[item.lines[0] - 1]?.start ?? 0)}</button>}
          </li>
        ))}
      </ul>
    </Section>
  )
  return (
    <div>
      {meeting.notesState === "failed" && <p className="mb-4 bg-secondary px-4 py-3">The notes could not be written. {meeting.notesMessage}</p>}
      {notes && (
        <div className="selectable">
          <p className="mb-6 max-w-[68ch] text-base leading-[26px]">{notes.summary}</p>
          {list("Next steps", notes.nextSteps, (item) => { const step = item as (typeof notes.nextSteps)[number]; return <>{step.owner && <strong className="font-semibold">{step.owner}: </strong>}{step.text}{step.due && <span className="text-muted-foreground">, {step.due}</span>}</> })}
          {list("Decisions", notes.decisions)}
          {list("Open questions", notes.questions)}
          {notes.topics.map((topic) => list(topic.heading, topic.points))}
        </div>
      )}
      {meeting.myNotes.trim() && <Section title="My notes" className="border-t"><p className="selectable py-3 leading-6 whitespace-pre-wrap">{meeting.myNotes}</p></Section>}
      <div className={notes || meeting.myNotes ? "border-t pt-6" : ""}>{button}</div>
    </div>
  )
}

function Transcript({ meeting, target, onPlay }: { meeting: MeetingDetail; target: number | null; onPlay?: (seconds: number) => void }) {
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
        <div key={index} id={`line-${index + 1}`} className={`-mx-2 flex gap-4 px-2 py-2 ${target === index + 1 ? "bg-accent text-accent-foreground" : ""}`}>
          <button disabled={!onPlay} onClick={() => onPlay?.(line.start)} aria-label={`Play from ${clock(line.start)}`} className="h-6 shrink-0 text-xs leading-6 text-muted-foreground tabular-nums underline-offset-2 enabled:hover:underline">{clock(line.start)}</button>
          <div className="min-w-0"><p className="leading-6 font-semibold">{speakerName(meeting, line.speaker)}</p><p className="selectable leading-6">{line.text}</p></div>
        </div>
      ))}
    </div>
  )
}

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
  return {
    playing, time,
    toggle: () => { if (playing) element().pause(); else void play() },
    seek: (seconds: number) => { element().currentTime = seconds; setTime(seconds) },
    playFrom: (seconds: number) => { element().currentTime = seconds; void play() },
  }
}
