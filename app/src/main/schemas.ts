import { z } from "zod"
import { MAX_HOTKEYS, MODELS, THEMES, type Hotkey, type MeetingNotes, type Requests, type Settings, type TranscriptLine } from "@shared/types"

// What comes from outside this process is checked here: files on disk, saved settings and requests from the windows.

/** The names in helper/Sources/FlowCore/Hotkey.swift. With any other name the helper refuses all settings. */
const modifier = z.enum(["leftControl", "rightControl", "leftOption", "rightOption", "leftShift", "rightShift", "leftCommand", "rightCommand", "fn", "control", "option", "shift", "command"])
export const hotkeySchema = z.object({ modifiers: z.array(modifier), key: z.number().int().min(0).max(65_535).nullable(), label: z.string() })
  .refine(({ modifiers, key }) => modifiers.length > 0 || key !== null) satisfies z.ZodType<Hotkey>

export const settingsSchema = z.object({
  hotkeys: z.array(hotkeySchema).min(1).max(MAX_HOTKEYS),
  pasteHotkey: hotkeySchema,
  activation: z.enum(["press", "hold"]),
  microphone: z.string().nullable(),
  model: z.enum(MODELS),
  removeFillers: z.boolean(),
  trailingSpace: z.boolean(),
  liveWords: z.boolean(),
  sounds: z.boolean(),
  pauseMusic: z.boolean(),
  autoNotes: z.boolean(),
  claudeMeetings: z.boolean(),
  claudeDictations: z.boolean(),
  audioDays: z.number().int().min(0),
  theme: z.enum(THEMES),
  appearance: z.enum(["system", "light", "dark"]),
  openAtLogin: z.boolean(),
}) satisfies z.ZodType<Settings>

export const transcriptSchema = z.array(z.object({ speaker: z.string(), start: z.number(), end: z.number(), text: z.string() })) satisfies z.ZodType<TranscriptLine[]>

const point = z.object({ text: z.string(), lines: z.array(z.number().int()) })
/** Also the form Claude has to answer in. */
export const notesSchema = z.object({
  title: z.string(),
  summary: z.string(),
  topics: z.array(z.object({ heading: z.string(), points: z.array(point) })),
  decisions: z.array(point),
  nextSteps: z.array(point.extend({ owner: z.string(), due: z.string() })),
  questions: z.array(point),
}) satisfies z.ZodType<MeetingNotes>

/** Ids name files and folders, so nothing else may pass as one. */
const id = z.string().regex(/^[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}$/)
export const isId = (text: string) => id.safeParse(text).success
const text = z.string().max(100_000)

export const requestArguments = {
  getSettings: z.tuple([]),
  updateSettings: z.tuple([settingsSchema.partial().strict()]),
  getStatus: z.tuple([]),
  requestPermission: z.tuple([z.enum(["microphone", "insertion", "systemAudio"])]),
  reloadModel: z.tuple([]),
  showLog: z.tuple([]),
  listDictations: z.tuple([text, z.number().int().positive()]),
  getStats: z.tuple([]),
  copy: z.tuple([text]),
  retry: z.tuple([id]),
  removeDictation: z.tuple([id]),
  listDictionary: z.tuple([]),
  addDictionary: z.tuple([z.string().max(200), z.string().max(200).nullable()]),
  removeDictionary: z.tuple([z.number().int()]),
  chooseHotkey: z.tuple([z.enum(["dictate", "paste"])]),
  stopChoosingHotkey: z.tuple([]),
  startMeeting: z.tuple([]),
  stopMeeting: z.tuple([]),
  listMeetings: z.tuple([text]),
  getMeeting: z.tuple([id]),
  updateMeeting: z.tuple([id, z.object({ title: text, myNotes: text, speakers: z.record(z.string().max(10), z.string().max(200)), autoNotes: z.boolean() }).partial().strict()]),
  correctLine: z.tuple([id, z.number().int().min(0), text]),
  correctNote: z.tuple([id, z.number().int().min(0).nullable(), text]),
  transcribeMeeting: z.tuple([id]),
  writeNotes: z.tuple([id]),
  copyNotes: z.tuple([id]),
  showMeeting: z.tuple([id]),
  removeMeeting: z.tuple([id]),
} satisfies { [Name in keyof Requests]: z.ZodType<Parameters<Requests[Name]>> }
