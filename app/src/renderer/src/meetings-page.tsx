import { ArrowUpRight, Circle } from "lucide-react"
import { useEffect, useId, useState } from "react"
import { clock } from "@shared/format"
import type { FoundMeeting, HelperStatus, Meeting, MeetingLevel } from "@shared/types"
import { Button, ButtonCell } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { MeetingPage, MyNotes, when, type Found } from "./meeting-page"
import { Chip, PageHeader } from "./page"
import { flow } from "./use-flow"

export function MeetingsPage({ status }: { status: HelperStatus }) {
  const [query, setQuery] = useState("")
  const [meetings, setMeetings] = useState<FoundMeeting[] | null>(null)
  const [open, setOpen] = useState<{ id: string; found?: Found } | null>(null)
  useEffect(() => {
    let current = true
    const load = () => void flow.listMeetings(query).then((list) => { if (current) setMeetings(list) })
    load()
    const stop = flow.onMeetings(load)
    return () => { current = false; stop() }
  }, [query])

  if (open) return <MeetingPage key={open.id} id={open.id} found={open.found} onBack={() => setOpen(null)} />
  const recording = meetings?.find((meeting) => meeting.state === "recording")
  const others = meetings?.filter((meeting) => meeting !== recording)
  return (
    <>
      <PageHeader title="Meetings">
        <Input type="search" aria-label="Search meetings" placeholder="Search" value={query} onChange={(event) => setQuery(event.target.value)} className="w-48 slim:w-20" />
        {!recording && <Button disabled={status.microphone !== "granted"} onClick={() => void flow.startMeeting()}>Record meeting<ButtonCell><Circle className="fill-current" /></ButtonCell></Button>}
      </PageHeader>
      <div className="scroll min-h-0 flex-1 overflow-y-auto">
        {status.running && status.systemAudio !== "granted" && (
          <div className="flex items-center gap-4 border-b bg-secondary px-6 py-3">
            <p className="flex-1">Allow system audio, or only your own voice is recorded.</p>
            <Button size="sm" onClick={() => void flow.requestPermission("systemAudio")}>{status.systemAudio === "denied" ? "Open System Settings" : "Allow system audio"}<ButtonCell><ArrowUpRight /></ButtonCell></Button>
          </div>
        )}
        {recording && <Recording key={recording.id} meeting={recording} />}
        {others?.length === 0 && (query || !recording) && (
          <div className="grid-lines flex h-full min-h-40 items-center justify-center px-8 text-center leading-6 text-muted-foreground">
            <p className="max-w-[46ch]">{query ? `Nothing matches “${query}”.` : "Works with any call app: your microphone and the sound of this Mac are recorded as two tracks. Tell everyone you are recording first."}</p>
          </div>
        )}
        {others?.map((meeting) => (
          <button key={meeting.id} onClick={() => setOpen({ id: meeting.id, found: meeting.line === null ? undefined : { line: meeting.line, text: query } })} className="flex w-full items-center gap-4 border-b px-6 py-4 text-left -outline-offset-2 outline-ring hover:bg-secondary/50 focus-visible:outline-2">
            <span className="min-w-0 flex-1">
              <span className="block truncate font-semibold">{meeting.title}</span>
              {meeting.match && <span className="mt-1 line-clamp-2 text-xs leading-5 text-muted-foreground">{meeting.match}</span>}
            </span>
            <StateText meeting={meeting} />
            <Chip label={when.format(meeting.startedAt)}>{clock(meeting.seconds)}</Chip>
          </button>
        ))}
      </div>
    </>
  )
}

function StateText({ meeting }: { meeting: Meeting }) {
  const text = meeting.state === "processing" ? "Transcribing" : meeting.state === "failed" ? "Failed" : meeting.notesState === "writing" ? "Writing notes" : meeting.notesState === "failed" ? "No notes yet" : null
  return text && <span className="text-xs text-muted-foreground">{text}</span>
}

function Recording({ meeting }: { meeting: Meeting }) {
  const [now, setNow] = useState(Date.now)
  const toClaude = useId()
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
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <span className="size-2.5 shrink-0 bg-red-500" aria-hidden />
        <span className="font-heading text-[30px] leading-[38px] font-bold tracking-[-0.02em] tabular-nums">{clock(seconds)}</span>
        <Meter label="You" level={level.mic} />
        <Meter label="Others" level={level.system} />
        <Button size="sm" variant="destructive" className="ml-auto" onClick={() => void flow.stopMeeting()}>Stop</Button>
      </div>
      {meeting.message && <p role="status" className="mt-3">{meeting.message}</p>}
      {seconds > 20 && !heard.system && !meeting.message && <p className="mt-3">Nothing heard from the others yet. If someone is talking, check the system audio permission.</p>}
      {seconds > 20 && !heard.mic && <p className="mt-3">Your microphone is silent. Check the microphone in Settings.</p>}
      <MyNotes meeting={meeting} className="mt-5" />
      <div className="mt-4 flex flex-wrap items-center gap-3 text-xs leading-5 text-muted-foreground">
        <Switch id={toClaude} checked={meeting.autoNotes} onCheckedChange={(autoNotes) => void flow.updateMeeting(meeting.id, { autoNotes })} />
        <label htmlFor={toClaude} className="min-w-0 flex-1">Send the transcript to Claude for notes when it ends</label>
        <p>Does everyone know you are recording?</p>
      </div>
    </section>
  )
}

function Meter({ label, level }: { label: string; level: number }) {
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      <span>{label}</span>
      <span role="meter" aria-label={`Level, ${label}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(Math.min(1, level) * 100)} className="h-1.5 w-20 overflow-hidden bg-accent"><span className="block h-full origin-left bg-foreground transition-transform duration-150" style={{ transform: `scaleX(${Math.min(1, Math.sqrt(level) * 2.2)})` }} /></span>
    </div>
  )
}
