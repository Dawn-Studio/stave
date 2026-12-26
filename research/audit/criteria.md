# Audit criteria

How Own Flow is scored. The same rules are used every time, so the numbers can be compared after improvements.

## How scoring works

1. Each category has five to seven checks. Every check gets **0 to 4**:

   | Score | Meaning |
   |---|---|
   | 4 | Nothing worth changing. You looked for problems and can say where. |
   | 3 | Good. Only small, cosmetic or rare problems. |
   | 2 | Works, with at least one real weakness a user or maintainer will meet. |
   | 1 | Weak. Several real problems, or one serious one. |
   | 0 | Missing, broken or harmful. |

   Half points are not allowed. `n/a` is allowed with a reason, and the check then leaves the calculation.
2. **Category score** = points / possible points × 100, rounded.
3. **Caps:** an open *critical* finding limits its category to 40, an open *high* finding to 70. Good work elsewhere cannot hide a serious problem.
4. **Overall** = sum of category score × weight / 100.
5. **Every score needs evidence:** a `file:line`, a number from the evidence folder, a screenshot name, or a source URL. A score without evidence is invalid. A score of 4 needs a sentence on what was tried to break it.
6. Confidence per category: high, medium or low. Low when it could only be judged by reading, not by measuring.

### Severity of findings

| Severity | Meaning |
|---|---|
| critical | Loses words or recordings, leaks private data, or lets another program or website take control |
| high | Breaks a main task, leaks memory or other resources in normal use, or is a realistic security hole |
| medium | Annoying, slow, confusing or hard to maintain, with a workaround |
| low | Cosmetic, or happens rarely |

Judge against what the app is: **one user, one Mac, macOS 15+, Apple silicon, not sold or distributed.** Missing things that only a product with many users needs (accounts, analytics, auto-update server, translations, Windows) are not findings. More code is not better: a suggestion that adds complexity must earn it.

## Categories

### 1. UX, weight 15
Nielsen's ten heuristics, response time limits (0.1 s, 1 s, 10 s), and what users of dictation and meeting apps praise and complain about.
- 1.1 Main task: from pressing the hotkey to text in the field, with few steps and no surprises
- 1.2 The state is always clear: listening, transcribing, failed, done
- 1.3 Errors say what happened and what to do, and no words are lost
- 1.4 User control: cancel, undo, retry, change hotkeys, stop
- 1.5 First run: permissions, model, first dictation
- 1.6 Meetings: starting, during, notes afterwards, finding things again
- 1.7 Wording: plain, consistent, short

### 2. UI and visual design, weight 10
Apple's Human Interface Guidelines, visual hierarchy, consistency with the Dawn Studio look. Judge the screenshots, not only the code.
- 2.1 Hierarchy, spacing and alignment
- 2.2 Typography
- 2.3 Colour, and both light and dark mode equally finished
- 2.4 The same thing looks and behaves the same everywhere
- 2.5 All states designed: empty, loading, error, long text, smallest window
- 2.6 The recording pill: visible, calm, small, clear at a glance
- 2.7 Feels at home on macOS

### 3. Accessibility, weight 8
WCAG 2.2 level AA.
- 3.1 Contrast: text 4.5:1, large text and controls 3:1, in both modes
- 3.2 Everything works with the keyboard, with visible focus
- 3.3 Names, roles and states for VoiceOver, including live changes
- 3.4 Target size at least 24 × 24 px, text can grow
- 3.5 Respects reduced motion, and colour is never the only signal

### 4. Clean and simple code, weight 15
The least code that does the job. Cognitive complexity, duplication, dead code, unnecessary abstraction.
- 4.1 No dead or unused code, exports, settings, files or dependencies
- 4.2 No needless functions, wrappers, layers or options (used once, adds nothing)
- 4.3 No duplicated logic, including between Swift and TypeScript
- 4.4 Functions and files are short and do one thing; low complexity
- 4.5 Names say what things are; comments explain why, not what
- 4.6 Types are honest: no hidden casts, no impossible states, errors not swallowed
- 4.7 Uses the platform and the libraries already there instead of its own version

### 5. Architecture and maintainability, weight 8
- 5.1 Clear parts with clear jobs, and dependencies in one direction
- 5.2 The contract between app and helper is explicit and safe to change
- 5.3 Data: schema, changes to it, backups, moving to a new version
- 5.4 Building from a fresh clone works, and is documented
- 5.5 Dependencies: few, current, replaceable, patched copies documented

### 6. Reliability and leaks, weight 14
- 6.1 No words or recordings lost on crash, quit, full disk or permission change
- 6.2 Memory, audio, file, timer, listener and process leaks
- 6.3 Threads and async: races, deadlocks, order of events
- 6.4 Recovers by itself: helper crash, unplugged microphone, sleep and wake
- 6.5 Edge cases: very long, very short, silent, two actions at once
- 6.6 Problems can be diagnosed afterwards

### 7. Security, weight 10
Electron's security checklist, OWASP, MCP security guidance, macOS permissions.
- 7.1 Electron settings: isolation, sandbox, CSP, navigation, fuses
- 7.2 IPC between window, main and helper: input checked, sender checked
- 7.3 The app has microphone, Accessibility and system audio access: can another program borrow it?
- 7.4 Injection: SQL, shell, prompt injection through transcripts, HTML from Claude
- 7.5 MCP server: read-only, only what is allowed, safe with hostile content
- 7.6 Dependencies: known holes, install scripts, bundled binaries

### 8. Privacy, weight 5
- 8.1 What leaves the Mac, and whether the user knows it
- 8.2 What stays on disk, who can read it, and whether deleting really deletes
- 8.3 Clipboard: old contents, clipboard managers, other devices
- 8.4 Recording other people: clear while it runs, consent
- 8.5 Only the permissions it needs, asked for at the right time

### 9. Performance, weight 8
- 9.1 Speed that is felt: hotkey to recording, end of speech to text
- 9.2 Memory and CPU when idle, and while recording
- 9.3 Database and search with years of data
- 9.4 Interface: re-renders, long lists, bundle size, start time
- 9.5 Disk: app size, recordings, clean-up

### 10. Tests, weight 7
- 10.1 What must never break is tested: saving words, hotkey logic, notes, search limits
- 10.2 Tests would really fail if the behaviour broke
- 10.3 Coverage of the risky parts, not the percentage alone
- 10.4 Fast, repeatable, not dependent on this Mac
- 10.5 What cannot be tested automatically is written down with a way to check it

## Sources behind the criteria

- [ISO/IEC 25010:2023](https://www.iso.org/standard/78176.html), the standard model for software product quality: checks that no area is missing
- [Nielsen Norman Group, severity ratings](https://www.nngroup.com/articles/how-to-rate-the-severity-of-usability-problems/): a 0 to 4 scale, independent raters, and the mean of three is good enough for many practical purposes. This is why there are three auditors who do not see each other's work.
- [Nielsen's ten heuristics](https://www.nngroup.com/articles/ten-usability-heuristics/) and [response time limits](https://www.nngroup.com/articles/response-times-3-important-limits/)
- [WCAG 2.2](https://www.w3.org/TR/WCAG22/)
- [Electron security checklist](https://www.electronjs.org/docs/latest/tutorial/security)
- [Bias in the Loop](https://arxiv.org/pdf/2604.16790): scores given by AI models shift between runs and with small cues. This is why every score needs evidence, why the measured numbers count on their own, and why a small change in a score means nothing.

Auditors add their own research per category.
