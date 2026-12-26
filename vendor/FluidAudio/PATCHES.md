# Local changes to FluidAudio v0.18.8 (commit 7e73ea3)

1. `Package.swift` is trimmed: no text-to-speech, no NeMo text normalisation, no CLI, no tests.
2. `AsrManager.swift`: the blank token id is `max(version.blankId, vocabulary.count)` for v3-family models.
   Ribbon 1 has 8,198 tokens instead of 8,192, so its blank id is 8198.
