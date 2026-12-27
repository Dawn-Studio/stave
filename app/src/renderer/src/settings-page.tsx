import { useEffect, useEffectEvent, useId, useState, type ReactNode } from "react"
import { X } from "lucide-react"
import { MAX_HOTKEYS, MODELS, THEMES, type HelperStatus, type Hotkey, type HotkeyUse, type Settings } from "@shared/types"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { PageHeader, Section } from "./page"
import { flow } from "./use-flow"

const MODEL_LABELS: Record<(typeof MODELS)[number], string> = { "ribbon-1": "Ribbon 1", "parakeet-ultra": "Parakeet Ultra" }
const THEME_LABELS: Record<(typeof THEMES)[number], string> = {
  dawn: "Dawn", "modern-minimal": "Modern Minimal", vercel: "Vercel", graphite: "Graphite", claude: "Claude", "t3-chat": "T3 Chat", "cosmic-night": "Cosmic Night",
}
const AUTOMATIC = "automatic"

export function SettingsPage({ settings, status }: { settings: Settings; status: HelperStatus }) {
  const set = (change: Partial<Settings>) => void flow.updateSettings(change)
  const choice = useKeyChoice((use, hotkey) => set(use === "paste" ? { pasteHotkey: hotkey } : { hotkeys: [...settings.hotkeys, hotkey] }))
  const missing = settings.microphone && !status.devices.some((device) => device.uid === settings.microphone)
  return (
    <>
      <PageHeader title="Settings" />
      <div className="scroll min-h-0 flex-1 overflow-y-auto px-6">
        <Group title="Dictation">
          <HotkeysRow choice={choice} hotkeys={settings.hotkeys} globeKeyBusy={status.globeKeyBusy} onChange={(hotkeys) => set({ hotkeys })} />
          <Choice label="How to use it" hint={settings.activation === "press" ? "Press again to finish. Holding works too. Another key within a second cancels." : "Release to finish. Double-tap for hands-free. Another key within a second cancels."} value={settings.activation} options={{ press: "Press once", hold: "Hold" }} onChange={(activation) => set({ activation })} />
          <Choice
            label="Microphone"
            hint={missing ? `Not connected. Using ${status.activeDevice}.` : settings.microphone ? undefined : `Using ${status.activeDevice || "none"}. Skips Bluetooth and virtual devices.`}
            value={settings.microphone ?? AUTOMATIC}
            options={{
              [AUTOMATIC]: "Automatic",
              ...Object.fromEntries(status.devices.map((device) => [device.uid, device.name])),
              ...(missing ? { [settings.microphone!]: "Disconnected device" } : {}),
            }}
            onChange={(uid) => set({ microphone: uid === AUTOMATIC ? null : uid })}
          />
          <Choice label="Speech model" hint="Both run on this Mac. Audio is never uploaded." value={settings.model} options={MODEL_LABELS} onChange={(model) => set({ model })} />
          <Toggle label="Show words while you speak" hint="A preview above the pill. The inserted text is read once more at the end." checked={settings.liveWords} onChange={(liveWords) => set({ liveWords })} />
          <Toggle label="Sound when recording starts and stops" checked={settings.sounds} onChange={(sounds) => set({ sounds })} />
          <Toggle label="Pause music while you dictate" hint="Spotify and Apple Music. macOS asks for permission the first time." checked={settings.pauseMusic} onChange={(pauseMusic) => set({ pauseMusic })} />
          <Row label="Paste the last dictation" hint={choice.problem("paste") ?? (choice.use === "paste" ? "A key with modifiers, such as Fn V. Esc cancels." : "Works in any app.")}>
            <div className="flex items-center gap-2">
              {choice.use === "paste" ? <PressedKeys keys={choice.keys} /> : <Keys>{settings.pasteHotkey.label}</Keys>}
              <ChooseButton choice={choice} use="paste">Change</ChooseButton>
            </div>
          </Row>
        </Group>
        <Group title="Text">
          <Toggle label="Remove filler words" hint="Only um, uh, erm and hmm. Every other word stays as you said it." checked={settings.removeFillers} onChange={(removeFillers) => set({ removeFillers })} />
          <Toggle label="Add a space after each dictation" checked={settings.trailingSpace} onChange={(trailingSpace) => set({ trailingSpace })} />
        </Group>
        <Group title="Meetings">
          <Toggle label="Write notes when a meeting ends" hint="For new meetings; you can choose again during each one. Sends the transcript and your notes to Claude, through Claude Code on this Mac. Audio is never sent. Whether Anthropic may train on it is set in your Claude account, under Privacy." checked={settings.autoNotes} onChange={(autoNotes) => set({ autoNotes })} />
        </Group>
        <Group title="Claude">
          <Toggle label="Let Claude search meetings" hint="Notes and transcripts. Only what Claude looks up is sent, and it cannot change anything." checked={settings.claudeMeetings} onChange={(claudeMeetings) => set({ claudeMeetings })} />
          <Toggle label="Let Claude search dictations" hint="Everything you dictated, including prompts to other apps." checked={settings.claudeDictations} onChange={(claudeDictations) => set({ claudeDictations })} />
        </Group>
        <Group title="Look">
          <Choice label="Theme" value={settings.theme} options={THEME_LABELS} onChange={(theme) => set({ theme })} />
          <Choice label="Appearance" value={settings.appearance} options={{ system: "Match macOS", light: "Light", dark: "Dark" }} onChange={(appearance) => set({ appearance })} />
        </Group>
        <Group title="This Mac">
          <Choice label="Keep recordings" hint="Audio of dictations and meetings. Text is always kept." value={String(settings.audioDays)} options={{ 7: "7 days", 30: "30 days", 90: "90 days", 0: "Forever" }} onChange={(days) => set({ audioDays: Number(days) })} />
          <Toggle label="Open at login" checked={settings.openAtLogin} onChange={(openAtLogin) => set({ openAtLogin })} />
        </Group>
      </div>
    </>
  )
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return <Section title={title} className="border-b last:border-b-0"><div className="divide-y">{children}</div></Section>
}

function Row({ label, hint, id, children }: { label: string; hint?: string; id?: string; children: ReactNode }) {
  return (
    <div className="flex min-h-16 items-center gap-6 py-3">
      <label htmlFor={id} className="min-w-0 flex-1">
        <span className="block font-medium">{label}</span>
        {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
      </label>
      {children}
    </div>
  )
}

type KeyChoice = ReturnType<typeof useKeyChoice>

/** One choice at a time: the helper reads the next keys pressed, for the hotkeys or for the paste shortcut. */
function useKeyChoice(onChosen: (use: HotkeyUse, hotkey: Hotkey) => void) {
  const [use, setUse] = useState<HotkeyUse | null>(null)
  const [keys, setKeys] = useState("")
  const [problem, setProblem] = useState<{ use: HotkeyUse; text: string } | null>(null)
  const choose = (next: HotkeyUse | null) => { setProblem(null); setKeys(""); setUse(next) }
  const chosen = useEffectEvent(onChosen)
  useEffect(() => {
    if (!use) return
    const stop = flow.onHotkeyChoice((choice) => {
      if (choice.state === "progress") setKeys(choice.text)
      else if (choice.state === "rejected") { setProblem({ use, text: choice.text }); setKeys("") }
      else {
        if (choice.state === "done") chosen(use, choice.hotkey)
        choose(null)
      }
    })
    void flow.chooseHotkey(use)
    return () => { stop(); void flow.stopChoosingHotkey() }
  }, [use])
  return { use, keys, choose, problem: (of: HotkeyUse) => problem?.use === of ? problem.text : null }
}

function Keys({ children }: { children: ReactNode }) {
  return <kbd className="flex h-8 items-center border bg-secondary px-3 font-sans text-xs whitespace-nowrap">{children}</kbd>
}

function PressedKeys({ keys }: { keys: string }) {
  return <kbd className="flex h-8 min-w-32 items-center justify-center border border-ring bg-secondary px-3 font-sans text-xs">{keys || "Press the keys"}</kbd>
}

function ChooseButton({ choice, use, disabled, children }: { choice: KeyChoice; use: HotkeyUse; disabled?: boolean; children: string }) {
  const choosing = choice.use === use
  return <Button variant="outline" size="sm" disabled={disabled} onClick={() => choice.choose(choosing ? null : use)}>{choosing ? "Cancel" : children}</Button>
}

function HotkeysRow({ choice, hotkeys, globeKeyBusy, onChange }: { choice: KeyChoice; hotkeys: Hotkey[]; globeKeyBusy: boolean; onChange: (hotkeys: Hotkey[]) => void }) {
  const globe = globeKeyBusy && hotkeys.some((hotkey) => hotkey.key === null && hotkey.modifiers.includes("fn"))
  const hint = choice.use === "dictate" ? "Any modifier keys together, such as Fn ⇧, or with another key, such as ⌥ Space. Esc cancels."
    : globe ? "If Fn also opens emoji: System Settings, Keyboard, set “Press 🌐 key to” to Do Nothing."
    : "Each one starts a dictation from any app."
  return (
    <Row label="Hotkeys" hint={choice.problem("dictate") ?? hint}>
      <div className="flex max-w-[60%] flex-wrap items-center justify-end gap-2">
        {hotkeys.map((hotkey) => (
          <Keys key={hotkey.label}>
            {hotkey.label}
            {!choice.use && hotkeys.length > 1 && (
              <button aria-label={`Remove ${hotkey.label}`} onClick={() => onChange(hotkeys.filter((other) => other !== hotkey))} className="-mr-2 ml-1 flex size-6 items-center justify-center text-muted-foreground outline-ring hover:text-foreground focus-visible:outline-2">
                <X className="size-3" />
              </button>
            )}
          </Keys>
        ))}
        {choice.use === "dictate" && <PressedKeys keys={choice.keys} />}
        <ChooseButton choice={choice} use="dictate" disabled={hotkeys.length >= MAX_HOTKEYS}>Add</ChooseButton>
      </div>
    </Row>
  )
}

function Choice<T extends string>({ label, hint, value, options, onChange }: { label: string; hint?: string; value: T; options: Record<T, string>; onChange: (value: T) => void }) {
  const id = useId()
  return (
    <Row label={label} hint={hint} id={id}>
      <Select value={value} onValueChange={(next) => onChange(next as T)}>
        <SelectTrigger id={id} className="w-48"><SelectValue /></SelectTrigger>
        <SelectContent position="popper">
          {(Object.entries(options) as [T, string][]).map(([key, text]) => <SelectItem key={key} value={key}>{text}</SelectItem>)}
        </SelectContent>
      </Select>
    </Row>
  )
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (checked: boolean) => void }) {
  const id = useId()
  return <Row label={label} hint={hint} id={id}><Switch id={id} checked={checked} onCheckedChange={onChange} /></Row>
}
