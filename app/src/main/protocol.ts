import { z } from "zod"
import type { HotkeyUse, Settings } from "@shared/types"
import { hotkeySchema } from "./schemas"

// The messages between the app and the Swift helper, one JSON object per line. The helper has the same list in
// helper/Sources/FlowCore/Messages.swift. Both sides are tested against helper/Tests/FlowCoreTests/messages.json.

const permission = z.enum(["granted", "denied", "unknown"])

export const helperEvent = z.union([
  z.object({ event: z.literal("level"), value: z.number() }),
  z.object({ event: z.literal("meetingLevel"), mic: z.number(), system: z.number() }),
  z.object({ event: z.literal("live"), text: z.string(), tentative: z.number() }),
  z.object({ event: z.literal("started") }),
  z.object({ event: z.literal("pasteLast") }),
  z.object({
    event: z.literal("status"), microphone: permission, insertion: z.enum(["granted", "denied"]), systemAudio: permission,
    devices: z.array(z.object({ uid: z.string(), name: z.string() })), activeDevice: z.string(), globeKeyBusy: z.boolean(),
  }),
  z.object({ event: z.literal("model"), state: z.enum(["loading", "ready", "failed"]), message: z.string().optional() }),
  z.object({ event: z.literal("state"), state: z.enum(["recording", "handsFree", "transcribing", "idle"]), id: z.string().optional() }),
  z.object({ event: z.literal("notice"), message: z.string() }),
  z.object({ event: z.literal("error"), message: z.string() }),
  z.object({ event: z.literal("hotkey"), state: z.enum(["progress", "rejected"]), text: z.string() }),
  z.object({ event: z.literal("hotkey"), state: z.literal("cancelled") }),
  z.object({ event: z.literal("hotkey"), state: z.literal("done"), hotkey: hotkeySchema }),
  z.object({
    event: z.literal("transcript"), id: z.string(), outcome: z.enum(["ok", "noSpeech", "microphoneSilent", "failed", "cancelled"]), seconds: z.number(),
    text: z.string().optional(), message: z.string().optional(), retry: z.boolean().optional(), app: z.string().optional(), pid: z.number().optional(),
    device: z.string().optional(), releasedAt: z.number().optional(), transcribeMs: z.number().optional(),
  }),
  z.object({ event: z.literal("inserted"), id: z.string(), result: z.enum(["typed", "pasted", "unread", "interrupted", "copied", "targetChanged"]), totalMs: z.number().optional() }),
  z.object({ event: z.literal("meeting"), id: z.string(), state: z.literal("recording"), warning: z.string().optional() }),
  z.object({ event: z.literal("meeting"), id: z.string(), state: z.enum(["startFailed", "problem", "failed"]), message: z.string() }),
  z.object({ event: z.literal("meeting"), id: z.string(), state: z.literal("stopped") }),
  z.object({ event: z.literal("meeting"), id: z.string(), state: z.literal("progress"), value: z.number() }),
  z.object({ event: z.literal("meeting"), id: z.string(), state: z.literal("ready"), lines: z.number(), seconds: z.number(), warning: z.string().optional() }),
])
export type HelperEvent = z.infer<typeof helperEvent>

export type HelperCommand =
  | ({ cmd: "configure"; recordingsDir: string; tapStarts: boolean; vocabulary: string[]; model?: string } & Pick<Settings, "hotkeys" | "pasteHotkey" | "microphone" | "liveWords" | "sounds">)
  | { cmd: "insert"; id: string; text: string; pid?: number; releasedAt?: number }
  | { cmd: "retry"; id: string; path: string }
  | { cmd: "chooseHotkey"; use: HotkeyUse }
  | { cmd: "requestPermission"; name: "insertion" | "systemAudio" }
  /** elapsed: seconds since the meeting began, 0 for a new one. */
  | { cmd: "meetingStart"; id: string; folder: string; elapsed: number }
  | { cmd: "meetingProcess"; id: string; folder: string; speakerModel?: string }
  | { cmd: "meetingStop" | "stopChoosingHotkey" | "status" }
