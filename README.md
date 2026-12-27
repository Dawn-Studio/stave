# Stave

Personal dictation and meeting notes for macOS. Speech recognition runs on this Mac, and every recording is on disk before it is transcribed.

![Notes of a sample meeting](docs/meeting-notes.png)

Built for one person and one kind of Mac: Apple silicon, macOS 15 or newer. There is no download; you build it yourself.

- **Dictation:** press Right Option, speak, press it again: the text appears in the app you are using. Holding the key works too, and Settings can switch to hold only or to other hotkeys: add as many as you like, such as Fn ⇧ or ⌥ Space. ⌃⌥V pastes the last dictation again; that shortcut can be changed too. Words show on screen while you speak, and Spotify or Apple Music pauses. Both can be turned off in Settings, and a sound at the start and end can be turned on. Esc cancels; anything longer than a few seconds stays in History for a day.
- **Meetings:** records your microphone and the sound of the Mac as two tracks, so it works with any call app and no bot joins. The transcript with speakers is made on this Mac. Claude then writes the notes through the installed Claude Code and its login; the transcript and your own notes are sent, never the audio. Turn that off in Settings, or for one meeting while it is recorded. Notes and transcript can be corrected afterwards. Tell everyone before you record.

- `helper/`: Swift process for the hotkey, microphone, speech model and inserting text
- `app/`: Electron and React for history, meetings, dictionary, settings and the recording pill
- `vendor/FluidAudio`: speech library with one patch, see its `PATCHES.md`
- `research/`: how the search for Claude was designed, and how the app is audited

## Speech models

They are not in this repository. Download them and unpack each into its own folder in `~/Library/Application Support/stave/models/`:

| Folder | Source | Needed for |
|---|---|---|
| `ribbon-1` | `coreml/openwhispr-ribbon-1-coreml.zip` from [OpenWhispr/ribbon-1](https://huggingface.co/OpenWhispr/ribbon-1) (AGPL-3.0) | Dictation and meetings, the default |
| `parakeet-ultra` | [FluidInference/parakeet-ultra-coreml](https://huggingface.co/FluidInference/parakeet-ultra-coreml) (CC BY 4.0) | The other choice in Settings |
| `nemotron-3-diarization` | `monolithic/v2/Nemotron3Diarizer_fast128.mlmodelc` and `learnable_sil_emb.bin` from [FluidInference/nemotron-3-diarization-coreml](https://huggingface.co/FluidInference/nemotron-3-diarization-coreml) | Telling speakers apart in meetings |

## Build

Needs Xcode 27 or newer, Node 22.16 or newer (not 23) and pnpm 11.

```sh
cd app
pnpm install && pnpm run setup
pnpm dist          # app/dist/Stave-darwin-arm64/Stave.app
```

Quit Stave, then replace the copy in `/Applications`.

### Your own certificate (recommended)

macOS remembers permissions by an app's signature. Without a certificate the build is only recognised by its identifier, `local.own-flow` (from the app's first name), so another program on the Mac could take that identifier and use your microphone permission. A free certificate of your own closes that:

1. Open Keychain Access, then Keychain Access > Certificate Assistant > Create a Certificate. Name it `Stave`, choose "Self-Signed Root" and "Code Signing".
2. `security find-identity -p codesigning` shows its SHA-1, the 40 characters in front of the name.
3. `STAVE_IDENTITY=<SHA-1> pnpm dist`, and allow `codesign` to use the key.

The first build signed this way is a new app to macOS: remove Stave from Microphone, Accessibility and System Audio Recording in System Settings, and allow it again. After that, use the same certificate for every build.

## Test

```sh
cd app && pnpm test && pnpm typecheck                  # database, search, notes, MCP server, messages
cd app && pnpm test:ui                                 # real clicks and keys in a hidden window, with sample data
cd helper && swift test                                # text rules, audio, a private clipboard, the helper as a program
helper/.build/release/FlowHelper microphone-test       # opens and closes the real microphone, keeps nothing
helper/.build/release/FlowHelper bench <model folder> clip.wav
helper/.build/release/FlowHelper live <model folder> clip.wav          # what the live words would show
helper/.build/release/FlowHelper meeting <folder> <speech model> [speaker model]
cd app && pnpm screenshots <folder>                    # every theme and page with sample data, checked for accessibility
```

`STAVE_DATA=<folder>` runs the app with a separate database. The packaged app refuses a debugging port; `STAVE_TEST_BUILD=1 node scripts/package.mjs` makes one in `dist/test` that allows it.

The messages between app and helper are described twice, in `app/src/main/protocol.ts` and `helper/Sources/FlowCore/Messages.swift`. Both are tested against `helper/Tests/FlowCoreTests/messages.json`: change that file first.

### By hand

After a change to the helper, and after a macOS update:

| Do | Expect |
|---|---|
| Press the hotkey, speak, press again | Text in the field, the old clipboard is back |
| Hold the hotkey for five seconds and touch another key | The dictation goes on |
| Press the hotkey, speak for six seconds, press Esc | "Cancelled", and a Transcribe button in History |
| Switch apps before the text arrives | "You switched apps", and the paste shortcut inserts it |
| Record a meeting while a video plays | Both levels move; the transcript has you and Speaker 1 |
| `killall -9 FlowHelper` during a meeting | A message, and the recording goes on within seconds |
| Unplug the microphone, or let the Mac sleep, during a meeting | The recording goes on with another microphone, or after waking |
| Settings: status of System Audio | Still right. It is read with a private macOS call (`SystemAudio.swift`) that an update can break |

## Data

Everything is in `~/Library/Application Support/stave`:

- `flow.db`: dictations, dictionary, settings, the list of meetings and the search index. `flow.backup.db` is a copy, made several times a day and after you delete something. If the database is ever damaged, the app goes back to the copy by itself, finds newer meetings again from their folders, and keeps the damaged file for 30 days.
- `recordings/`: one file for each dictation.
- `meetings/`: one folder for each meeting with `audio.m4a` (you on the left, the others on the right), `transcript.json`, `transcript.md`, `notes.json` and `notes.md`. When Claude writes the notes again, the ones before stay in `notes.previous.json`.
- `models/`: the speech models.
- `stave.log`: what happened and how long it took, never what was said. "Show log" in the menu bar opens it.

Deleted text is overwritten in the database, its index and its copy. A Time Machine backup keeps its own.

## Design

The look follows the [Dawn Studio](https://dawn-studio-marketing.vercel.app/) site. The dark colours in `app/themes/dawn.json` are the site's own. The site has no light mode, so the light colours were made for this app. Fonts are bundled: Manrope for titles, Inter for the rest. The recording pill is the exception: small, round and black in both modes.

The other files in `app/themes/` come from [tweakcn](https://tweakcn.com) and change colours and corners only. To add one, save its registry JSON there, run `pnpm run setup`, and add its name in `src/shared/types.ts` and `settings-page.tsx`.

## Claude

Claude can search meetings and dictations through a read-only MCP server that comes with the app (`app/src/main/mcp-server.ts`). It works while the app is closed, and runs with the Node on your Mac. What it may search is set in Settings, under Claude. To connect Claude Code:

```sh
claude mcp add --scope user --transport stdio stave -- "/Applications/Stave.app/Contents/Resources/mcp"
```

`pnpm eval` lets real Claude answer questions about a made-up archive. Run it after changing a tool or its description. Background: [research/mcp.md](research/mcp.md).

## Good to know

- Presses with nothing in them (under 0.4 s, or under 2 s without words) are dropped without a trace.
- The speech model needs about 1 GB of free disk space while macOS prepares it. When the disk is nearly full, macOS deletes the prepared copy. Loading then takes up to half a minute instead of a second, or fails. You can speak meanwhile: the text follows when the model is ready.
- A meeting does not start with less than 1 GB free. An hour of both sides needs about 230 MB until it is transcribed, and about 25 MB after that.
- Themes are corrected while building: text that is too faint gets darker or lighter until it meets WCAG AA (`app/scripts/contrast.mjs`).

## License

[MIT](LICENSE). Code from others keeps its own license, see [THIRD_PARTY.md](THIRD_PARTY.md). The speech models are separate downloads with their own terms.
