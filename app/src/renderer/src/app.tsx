import { BookA, History, Settings2, Users } from "lucide-react"
import { useEffect, useState } from "react"
import { Toaster } from "sonner"
import { DictionaryPage } from "./dictionary-page"
import { HistoryPage } from "./history-page"
import { MeetingsPage } from "./meetings-page"
import { SettingsPage } from "./settings-page"
import { Chip, Mark } from "./page"
import { Setup } from "./setup"
import { flow, useSettings, useStatus } from "./use-flow"

const PAGES = [
  { id: "history", label: "History", icon: History },
  { id: "meetings", label: "Meetings", icon: Users },
  { id: "dictionary", label: "Dictionary", icon: BookA },
  { id: "settings", label: "Settings", icon: Settings2 },
] as const

export function App() {
  const settings = useSettings()
  const status = useStatus()
  const [page, setPage] = useState<(typeof PAGES)[number]["id"]>("history")
  useEffect(() => flow.onPage(setPage), [])
  if (!settings || !status) return null
  return (
    <div className="flex h-full">
      <nav className="drag flex w-52 shrink-0 slim:w-14 slim:px-2.5 flex-col border-r border-sidebar-border bg-sidebar px-3 pb-4 text-sidebar-foreground">
        <div className="mb-3 flex h-28 shrink-0 items-end gap-2.5 px-2.5 pb-7 text-foreground short:h-[88px] short:pb-5 slim:px-2">
          <Mark className="mb-0.5 size-[18px]" />
          <span className="slim:sr-only font-heading text-[17px] leading-[22px] font-bold tracking-[-0.02em]">Stave</span>
        </div>
        {PAGES.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            data-page={id}
            aria-current={page === id ? "page" : undefined}
            onClick={() => setPage(id)}
            className="no-drag flex h-9 items-center gap-2.5 rounded-md px-2.5 text-left font-medium outline-ring transition-colors duration-150 hover:text-sidebar-accent-foreground focus-visible:outline-2 aria-[current]:bg-sidebar-accent aria-[current]:text-sidebar-accent-foreground"
          >
            <Icon className="size-4 opacity-70" />
            <span className="slim:sr-only">{label}</span>
          </button>
        ))}
        <div className="mt-auto space-y-2 px-2.5 leading-[18px] text-xs text-muted-foreground slim:hidden">
          {settings.hotkeys.slice(0, 3).map((hotkey, index) => (
            <Chip key={hotkey.label} label={index > 0 ? "or" : settings.activation === "press" ? "Press" : "Hold"}>{hotkey.label}</Chip>
          ))}
          {settings.hotkeys.length > 3 && <p>and {settings.hotkeys.length - 3} more in Settings</p>}
          <p>{settings.activation === "press" ? "Press again to finish." : "Double-tap for hands-free."} Esc cancels.</p>
        </div>
      </nav>
      <main className="flex min-w-0 flex-1 flex-col">
        <Setup status={status} />
        {page === "history" && <HistoryPage settings={settings} />}
        {page === "meetings" && <MeetingsPage status={status} />}
        {page === "dictionary" && <DictionaryPage />}
        {page === "settings" && <SettingsPage settings={settings} status={status} />}
      </main>
      <Toaster position="bottom-right" toastOptions={{ className: "!bg-popover !text-popover-foreground !border-border !rounded-md !font-sans" }} />
    </div>
  )
}
