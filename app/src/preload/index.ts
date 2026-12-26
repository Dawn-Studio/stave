import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron"
import type { Requests } from "@shared/types"

const call = (name: string) => (...args: unknown[]) => ipcRenderer.invoke(name, ...args)
const on = (channel: string) => (listener: (value: unknown) => void) => {
  const handler = (_event: IpcRendererEvent, value: unknown) => listener(value)
  ipcRenderer.on(channel, handler)
  return () => { ipcRenderer.off(channel, handler) }
}

const requests = [
  "getSettings", "updateSettings", "getStatus", "requestPermission", "reloadModel", "showLog", "listDictations", "getStats", "copy", "retry",
  "removeDictation", "listDictionary", "addDictionary", "removeDictionary", "chooseHotkey", "stopChoosingHotkey",
  "startMeeting", "stopMeeting", "listMeetings", "getMeeting", "updateMeeting", "correctLine", "correctNote", "transcribeMeeting", "writeNotes", "copyNotes", "showMeeting", "removeMeeting",
] as const satisfies readonly (keyof Requests)[]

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
  onPage: on("page"),
})
