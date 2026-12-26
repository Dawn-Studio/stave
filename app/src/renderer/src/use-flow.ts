import { useEffect, useState } from "react"
import type { FlowApi, HelperStatus, Settings } from "@shared/types"

declare global { interface Window { flow: FlowApi } }
export const flow = window.flow

/** Settings from the main process, with the chosen theme applied to this window. */
export function useSettings(): Settings | null {
  const [settings, setSettings] = useState<Settings | null>(null)
  useEffect(() => {
    void flow.getSettings().then(setSettings)
    return flow.onSettings(setSettings)
  }, [])
  const theme = settings?.theme
  useEffect(() => { if (theme) document.documentElement.dataset.theme = theme }, [theme])
  useEffect(() => {
    // The main process sets the appearance, so this also follows a forced light or dark mode.
    const dark = matchMedia("(prefers-color-scheme: dark)")
    const apply = () => document.documentElement.classList.toggle("dark", dark.matches)
    apply()
    dark.addEventListener("change", apply)
    return () => dark.removeEventListener("change", apply)
  }, [])
  return settings
}

export function useStatus(): HelperStatus | null {
  const [status, setStatus] = useState<HelperStatus | null>(null)
  useEffect(() => {
    void flow.getStatus().then(setStatus)
    return flow.onStatus(setStatus)
  }, [])
  return status
}
