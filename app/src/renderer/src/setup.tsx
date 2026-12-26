import { useEffect, useState } from "react"
import type { HelperStatus } from "@shared/types"
import { ArrowUpRight, RotateCcw } from "lucide-react"
import { Button, ButtonCell } from "@/components/ui/button"
import { flow } from "./use-flow"

/** Shown above every page until dictation can work. */
export function Setup({ status }: { status: HelperStatus }) {
  // Starting takes a moment, and that is nothing to report.
  const [missing, setMissing] = useState(false)
  useEffect(() => {
    if (status.running) return setMissing(false)
    const timer = setTimeout(() => setMissing(true), 3000)
    return () => clearTimeout(timer)
  }, [status.running])
  const steps: { text: string; action?: { label: string; run: () => void } }[] = []
  if (missing) steps.push({ text: "The recorder is not running, so the hotkey does nothing. Own Flow keeps trying to start it.", action: { label: "Show log", run: () => void flow.showLog() } })
  if (status.running && status.microphone !== "granted") {
    steps.push({
      text: status.microphone === "denied" ? "Microphone access is off." : "Own Flow needs your microphone.",
      action: { label: status.microphone === "denied" ? "Open System Settings" : "Allow microphone", run: () => void flow.requestPermission("microphone") },
    })
  }
  if (status.running && status.insertion !== "granted") {
    steps.push({
      text: "Accessibility access is needed for the hotkey and for inserting text.",
      action: { label: "Open System Settings", run: () => void flow.requestPermission("insertion") },
    })
  }
  if (status.model === "failed" || status.model === "missing") {
    steps.push({ text: `The speech model did not load. ${status.modelMessage ?? ""}`, action: { label: "Try again", run: () => void flow.reloadModel() } })
  }
  if (status.running && status.model === "loading") steps.push({ text: "Loading the speech model. This takes a few seconds, or up to half a minute after an update. You can already speak." })
  return (
    <section aria-label="Setup" role="status" className="drag border-b bg-secondary px-6 py-3 empty:hidden">
      {steps.map(({ text, action }) => (
        <div key={text} className="flex min-h-9 items-center gap-4">
          <p className="min-w-0 flex-1 break-words">{text}</p>
          {action && <Button size="sm" className="no-drag" onClick={action.run}>{action.label}<ButtonCell>{action.label === "Try again" ? <RotateCcw /> : <ArrowUpRight />}</ButtonCell></Button>}
        </div>
      ))}
    </section>
  )
}
