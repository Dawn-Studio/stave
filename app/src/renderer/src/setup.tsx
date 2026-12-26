import type { HelperStatus } from "@shared/types"
import { ArrowUpRight } from "lucide-react"
import { Button, ButtonCell } from "@/components/ui/button"
import { flow } from "./use-flow"

/** Shown above every page until dictation can work. */
export function Setup({ status }: { status: HelperStatus }) {
  const steps: { text: string; action?: { label: string; run: () => void } }[] = []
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
  if (status.model === "failed" || status.model === "missing") steps.push({ text: `The speech model did not load. ${status.modelMessage ?? ""}` })
  if (status.running && status.model === "loading") steps.push({ text: "Loading the speech model. The first time takes about 10 seconds." })
  if (!steps.length) return null
  return (
    <section aria-label="Setup" className="drag border-b bg-secondary px-6 py-3">
      {steps.map(({ text, action }) => (
        <div key={text} className="flex min-h-9 items-center gap-4">
          <p className="min-w-0 flex-1">{text}</p>
          {action && <Button size="sm" className="no-drag" onClick={action.run}>{action.label}<ButtonCell><ArrowUpRight /></ButtonCell></Button>}
        </div>
      ))}
    </section>
  )
}
