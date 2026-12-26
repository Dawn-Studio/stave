import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron"
import type { FlowApi } from "@shared/types"

const call = (name: string) => (...args: unknown[]) => ipcRenderer.invoke(name, ...args)
const on = (channel: string) => (listener: (value: unknown) => void) => {
  const handler = (_event: IpcRendererEvent, value: unknown) => listener(value)
  ipcRenderer.on(channel, handler)
  return () => { ipcRenderer.off(channel, handler) }
}

const requests = [
  "getSettings", "updateSettings", "getStatus", "requestPermission", "listDictations", "getStats", "copy", "retry",
  "removeDictation", "listDictionary", "addDictionary", "removeDictionary", "toggleRecording", "chooseHotkey", "stopChoosingHotkey",
  "startMeeting", "stopMeeting", "listMeetings", "getMeeting", "updateMeeting", "transcribeMeeting", "writeNotes", "copyNotes", "showMeeting", "removeMeeting",
] as const satisfies readonly (keyof FlowApi)[]

contextBridge.exposeInMainWorld("flow", {
  ...Object.fromEntries(requests.map((name) => [name, call(name)])),
  onStatus: on("status"),
  onDictationsChanged: on("dictations"),
  onPill: on("pill"),
  onLevel: on("level"),
  onSettings: on("settings"),
  onHotkeyChoice: on("hotkeyChoice"),
  onLive: on("live"),
  onMeetings: on("meetings"),
  onMeetingLevel: on("meetingLevel"),
  onMeetingProgress: on("meetingProgress"),
})
