# Own Flow

Personal dictation and meeting notes for macOS. Speech recognition runs on this Mac, and every recording is on disk before it is transcribed.

![Notes of a sample meeting](docs/meeting-notes.png)

Built for one person and one kind of Mac: Apple silicon, macOS 15 or newer. There is no download; you build it yourself.

- **Dictation:** press Right Option, speak, press it again: the text appears in the app you are using. Holding the key works too, and Settings can switch to hold only or to other hotkeys: add as many as you like, such as Fn ⇧ or ⌥ Space. ⌃⌥V pastes the last dictation again; that shortcut can be changed too. Words show on screen while you speak, and Spotify or Apple Music pauses. Both can be turned off in Settings.
- **Meetings:** records your microphone and the sound of the Mac as two tracks, so it works with any call app and no bot joins. The transcript with speakers is made on this Mac. Claude then writes the notes through the installed Claude Code and its login; the transcript and your own notes are sent, never the audio. Turn that off in Settings. Tell everyone before you record.

- `helper/`: Swift process for the hotkey, microphone, speech model and inserting text
- `app/`: Electron and React for history, meetings, dictionary, settings and the recording pill
- `vendor/FluidAudio`: speech library with one patch, see its `PATCHES.md`
- `research/`: how the search for Claude was designed, and how the app is audited

## Speech models

They are not in this repository. Download them and unpack each into its own folder in `~/Library/Application Support/own-flow/models/`:

| Folder | Source | Needed for |
|---|---|---|
| `ribbon-1` | `coreml/openwhispr-ribbon-1-coreml.zip` from [OpenWhispr/ribbon-1](https://huggingface.co/OpenWhispr/ribbon-1) (AGPL-3.0) | Dictation and meetings, the default |
| `parakeet-ultra` | [FluidInference/parakeet-ultra-coreml](https://huggingface.co/FluidInference/parakeet-ultra-coreml) (CC BY 4.0) | The other choice in Settings |
| `nemotron-3-diarization` | `monolithic/v2/Nemotron3Diarizer_fast128.mlmodelc` and `learnable_sil_emb.bin` from [FluidInference/nemotron-3-diarization-coreml](https://huggingface.co/FluidInference/nemotron-3-diarization-coreml) | Telling speakers apart in meetings |

## Build

```sh
cd app
pnpm install && pnpm run setup
pnpm dist          # app/dist/Own Flow-darwin-arm64/Own Flow.app
```

Quit Own Flow, then replace the copy in `/Applications`.

## Test

```sh
cd app && pnpm test && pnpm typecheck
cd helper && swift test
helper/.build/release/FlowHelper pasteboard-test       # uses a private clipboard, never yours
helper/.build/release/FlowHelper microphone-test       # opens and closes the real microphone, keeps nothing
helper/.build/release/FlowHelper bench <model folder> clip.wav
helper/.build/release/FlowHelper live <model folder> clip.wav          # what the live words would show
helper/.build/release/FlowHelper meeting <folder> <speech model> [speaker model]
cd app && pnpm screenshots <folder>                    # every theme and page, sample data
```

`OWN_FLOW_DATA=<folder>` runs the app with a separate database.

## Data

Everything is in `~/Library/Application Support/own-flow`: `flow.db`, `recordings/`, `meetings/` and `models/` (`ribbon-1`, `parakeet-ultra`, `nemotron-3-diarization`).

Each meeting is a folder with `audio.m4a` (you on the left, the others on the right), `transcript.json`, `transcript.md`, `notes.json` and `notes.md`.

## Design

The look follows the [Dawn Studio](https://dawn-studio-marketing.vercel.app/) site. The dark colours in `app/themes/dawn.json` are the site's own. The site has no light mode, so the light colours were made for this app. Fonts are bundled: Manrope for titles, Inter for the rest. The recording pill is the exception: small, round and black in both modes.

The other files in `app/themes/` come from [tweakcn](https://tweakcn.com) and change colours and corners only. To add one, save its registry JSON there, run `pnpm run setup`, and add its name in `src/shared/types.ts` and `settings-page.tsx`.

## Claude

Claude can search meetings and dictations through a read-only MCP server inside the app (`app/src/main/mcp-server.ts`). It works while the app is closed. What it may search is set in Settings, under Claude. To connect Claude Code again:

```sh
A="/Applications/Own Flow.app/Contents"
claude mcp add --scope user own-flow -e ELECTRON_RUN_AS_NODE=1 -- "$A/MacOS/Own Flow" "$A/Resources/app.asar/out/main/mcp.js"
```

`pnpm eval` lets real Claude answer questions about a made-up archive. Run it after changing a tool or its description. Background: [research/mcp.md](research/mcp.md).

## Good to know

- Presses with nothing in them (under 0.4 s, or under 2 s without words) are dropped without a trace.
- The speech model needs about 1 GB of free disk space while macOS prepares it. When the disk is nearly full, macOS deletes the prepared copy: loading then takes 15 seconds or more, or fails.

## License

[MIT](LICENSE). Code from others keeps its own license, see [THIRD_PARTY.md](THIRD_PARTY.md). The speech models are separate downloads with their own terms.
