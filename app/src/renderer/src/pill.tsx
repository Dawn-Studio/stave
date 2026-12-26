import { useEffect, useRef, useState } from "react"
import { createRoot } from "react-dom/client"
import { barHeight } from "@shared/level"
import type { PillState } from "@shared/types"
import "./styles.css"
import { flow, useSettings } from "./use-flow"

const BARS = 13

function Bars() {
  const bars = useRef<(HTMLSpanElement | null)[]>([])
  useEffect(() => {
    const levels = Array<number>(BARS).fill(0)
    return flow.onLevel((level) => {
      levels.push(barHeight(level))
      levels.shift()
      // Written straight to the DOM: about 30 updates a second do not need React.
      levels.forEach((value, index) => {
        const bar = bars.current[index]
        if (bar) bar.style.transform = `scaleY(${Math.max(0.12, value)})`
      })
    })
  }, [])
  return (
    <div className="flex h-3.5 items-center gap-[2px]">
      {Array.from({ length: BARS }, (_, index) => (
        <span key={index} ref={(node) => { bars.current[index] = node }} className="h-full w-[2px] rounded-full bg-white transition-transform duration-75" style={{ transform: "scaleY(0.12)" }} />
      ))}
    </div>
  )
}

function Pill() {
  useSettings()
  const [state, setState] = useState<PillState>({ kind: "hidden" })
  const [words, setWords] = useState<string[]>([])
  const [tentative, setTentative] = useState(0)
  const kind = useRef<PillState["kind"]>("hidden")
  const noteTimer = useRef(0)
  useEffect(() => flow.onPill((next) => {
    setState(next)
    clearTimeout(noteTimer.current)
    if (next.kind === "recording" && next.note) noteTimer.current = window.setTimeout(() => setState({ ...next, note: undefined }), 4000)
    // The words stay while one dictation goes from recording to transcribing, and go before the next one.
    const sameDictation = next.kind === "transcribing" || (next.kind === "recording" && kind.current === "recording")
    if (!sameDictation) setWords([])
    kind.current = next.kind
  }), [])
  useEffect(() => flow.onLive((live) => { setWords(live.text.split(" ").slice(-70)); setTentative(live.tentative) }), [])
  if (state.kind === "hidden") return null
  const solid = Math.max(0, words.length - tentative)
  return (
    <div className="flex h-full flex-col items-center justify-end gap-1.5 pb-2 text-white">
      {words.length > 0 && (state.kind === "recording" || state.kind === "transcribing") && (
        <div className="flex max-h-[72px] max-w-[440px] flex-col justify-end overflow-hidden rounded-2xl border border-white/15 bg-neutral-950 px-3.5 py-2 text-[13px] leading-[18px]">
          <p>{words.slice(0, solid).join(" ")} <span className="text-white/60">{words.slice(solid).join(" ")}</span></p>
        </div>
      )}
      <div role="status" className="flex h-7 max-w-full shrink-0 items-center gap-2 rounded-full border border-white/15 bg-neutral-950 px-3 text-xs">
        {state.kind === "recording" && (
          <>
            {state.handsFree && <span className="size-1.5 shrink-0 rounded-full bg-red-500" />}
            <Bars />
            <span className="sr-only">{state.handsFree ? "Recording, hands-free" : "Recording"}</span>
            {state.note && <span className="truncate">{state.note}</span>}
          </>
        )}
        {state.kind === "transcribing" && <><span className="size-1.5 shrink-0 animate-pulse rounded-full bg-white" /><span>{state.loading ? "Loading the speech model" : "Transcribing"}</span></>}
        {state.kind === "message" && (
          <>
            {state.tone === "error" && <span className="size-1.5 shrink-0 rounded-full bg-red-500" />}
            <span className="truncate">{state.text}</span>
          </>
        )}
      </div>
    </div>
  )
}

createRoot(document.getElementById("root")!).render(<Pill />)
