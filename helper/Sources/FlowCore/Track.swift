import Foundation

/// One sound track being written to disk.
public final class Track {
    /// Called once, when sound could not be saved. Later sound is still tried: space may have been freed.
    public var onFailure: ((String) -> Void)?
    private let writer: WavWriter
    /// When sample 0 was, on the system clock. nil: write what comes, without filling gaps.
    private let zero: TimeInterval?
    private var failed = false

    /// `elapsed` is nil for a dictation. For a meeting it is the time since the meeting began: more than 0 continues
    /// the file that is there, and the time in between becomes silence, so both tracks stay in step.
    public init(url: URL, elapsed: TimeInterval?, now: TimeInterval) throws {
        do { writer = try WavWriter(url: url, resume: (elapsed ?? 0) > 0) } catch { throw Failure(Self.explain(error)) }
        zero = elapsed.map { now - $0 }
    }

    public func append(_ block: UnsafeBufferPointer<Int16>, at now: TimeInterval) {
        do {
            if let zero {
                let gap = TrackClock.missingSamples(elapsed: now - zero, written: writer.count, incoming: block.count)
                if gap > 0 { try writer.appendSilence(gap) }
            }
            try writer.append(block)
        } catch {
            guard !failed else { return }
            failed = true
            onFailure?(Self.explain(error))
        }
    }

    public func close() throws { try writer.close() }

    public struct Failure: LocalizedError {
        public let errorDescription: String?
        public init(_ message: String) { errorDescription = message }
    }

    static func explain(_ error: Error) -> String {
        (error as? CocoaError)?.code == .fileWriteOutOfSpace || AvailableSpace.isLow
            ? "Your disk is full" : "The recording could not be saved"
    }
}

public enum AvailableSpace {
    /// Bytes free in the home folder.
    public static var bytes: Int {
        (try? URL(fileURLWithPath: NSHomeDirectory()).resourceValues(forKeys: [.volumeAvailableCapacityKey]).volumeAvailableCapacity) ?? .max
    }
    static var isLow: Bool { bytes < 50_000_000 }
}
