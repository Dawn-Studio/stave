import FlowCore
import FluidAudio
import Foundation

actor Transcriber {
    struct Output { let text: String; let milliseconds: Double }
    enum Failure: LocalizedError {
        case notLoaded, diskFull
        var errorDescription: String? {
            switch self {
            case .notLoaded: return "The speech model is not loaded"
            case .diskFull: return "Your disk is full, so the speech model can't run. Free some space"
            }
        }
    }

    /// macOS deletes the compiled model when the disk runs low and needs room to build it again.
    /// Its own error only says "unsupported model".
    private static func explain(_ error: Error) -> Error {
        AvailableSpace.bytes < 2_000_000_000 ? Failure.diskFull : error
    }

    private var manager: AsrManager?
    private var vocabulary: [String] = []
    private var loading: Task<Void, Error>?
    private var loads = 0

    func load(directory: URL) async throws {
        let task = Task { try await open(directory) }
        loading = task
        try await task.value
    }

    private func open(_ directory: URL) async throws {
        loads += 1
        let started = loads
        manager = nil
        // Ribbon 1 and Parakeet Ultra share Parakeet v3's layout.
        let models = try AsrModels.loadLocal(from: directory, version: .v3)
        let next = AsrManager(config: .default)
        try await next.loadModels(models)
        await next.setCustomVocabulary(vocabulary.map { CustomVocabularyTerm(text: $0) })
        // While this one loaded, another may have been chosen.
        guard started == loads else { throw CancellationError() }
        manager = next
        // The first run compiles for the Neural Engine; do it now, not on the first dictation.
        // A model that cannot run must not look ready.
        _ = try await transcribe([Float](repeating: 0, count: 16_000))
    }

    func setVocabulary(_ terms: [String]) async {
        vocabulary = terms
        await manager?.setCustomVocabulary(terms.map { CustomVocabularyTerm(text: $0) })
    }

    func transcribe(_ samples: [Float]) async throws -> Output {
        let start = ContinuousClock.now
        let text = try await recognise(samples).text
        let elapsed = ContinuousClock.now - start
        return Output(
            text: text.trimmingCharacters(in: .whitespacesAndNewlines),
            milliseconds: Double(elapsed.components.seconds) * 1000
                + Double(elapsed.components.attoseconds) / 1e15)
    }

    /// Words with times in seconds, shifted by `offset`.
    func words(_ samples: [Float], offset: Double) async throws -> [MeetingTranscript.Word] {
        buildWordTimings(from: try await recognise(samples).tokenTimings ?? []).map {
            .init($0.word, $0.startTime + offset, $0.endTime + offset)
        }
    }

    private func recognise(_ samples: [Float]) async throws -> ASRResult {
        // Something said while the model is still loading waits for it.
        var waited: Task<Void, Error>?
        while manager == nil, let loading, loading != waited { waited = loading; _ = await loading.result }
        guard let manager else { throw Failure.notLoaded }
        // A little trailing silence keeps the last word; the model also rejects very short clips.
        let padded = samples + [Float](repeating: 0, count: max(4_000, 16_000 - samples.count))
        var state = TdtDecoderState.make(decoderLayers: await manager.decoderLayerCount)
        do { return try await manager.transcribe(padded, decoderState: &state) } catch { throw Self.explain(error) }
    }
}
