import Foundation

/// Streams 16 kHz mono 16-bit audio to a WAV file. The header is refreshed as audio arrives,
/// so the file stays playable if the app is killed in the middle of a recording.
public final class WavWriter {
    public static let sampleRate = 16_000
    static let headerSize = 44

    private let handle: FileHandle
    private var dataBytes = 0
    private var bytesSinceHeader = 0
    /// Samples in the file.
    public var count: Int { dataBytes / 2 }

    /// `resume` goes on writing at the end of a file that is there already.
    public init(url: URL, resume: Bool = false) throws {
        try FileManager.default.createDirectory(
            at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let size = resume ? (try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? Int) ?? 0 : 0
        if size < Self.headerSize {
            guard FileManager.default.createFile(
                atPath: url.path, contents: Self.header(dataBytes: 0), attributes: [.posixPermissions: 0o600])
            else { throw CocoaError(.fileWriteUnknown) }
        } else {
            dataBytes = (size - Self.headerSize) / 2 * 2
        }
        handle = try FileHandle(forWritingTo: url)
        try handle.seek(toOffset: UInt64(Self.headerSize + dataBytes))
    }

    public func append(_ samples: UnsafeBufferPointer<Int16>) throws {
        let data = Data(buffer: samples)
        do { try handle.write(contentsOf: data) } catch {
            // Half a block may have been written. Without this, everything after it could turn into noise.
            try? handle.truncate(atOffset: UInt64(Self.headerSize + dataBytes))
            throw error
        }
        dataBytes += data.count
        bytesSinceHeader += data.count
        if bytesSinceHeader >= Self.sampleRate * 2 { try refreshHeader() }
    }

    public func appendSilence(_ count: Int) throws {
        let block = [Int16](repeating: 0, count: 16_000)
        var left = count
        while left > 0 {
            try block.withUnsafeBufferPointer { try append(UnsafeBufferPointer(rebasing: $0.prefix(left))) }
            left -= min(left, block.count)
        }
    }

    public func close() throws {
        try refreshHeader()
        try handle.close()
    }

    private func refreshHeader() throws {
        try handle.seek(toOffset: 0)
        try handle.write(contentsOf: Self.header(dataBytes: dataBytes))
        try handle.seekToEnd()
        bytesSinceHeader = 0
    }

    static func header(dataBytes: Int) -> Data {
        var data = Data()
        func text(_ value: String) { data.append(contentsOf: value.utf8) }
        func number<T: FixedWidthInteger>(_ value: T) {
            withUnsafeBytes(of: value.littleEndian) { data.append(contentsOf: $0) }
        }
        text("RIFF"); number(UInt32(36 + dataBytes)); text("WAVE")
        text("fmt "); number(UInt32(16)); number(UInt16(1)); number(UInt16(1))
        number(UInt32(sampleRate)); number(UInt32(sampleRate * 2)); number(UInt16(2)); number(UInt16(16))
        text("data"); number(UInt32(dataBytes))
        return data
    }

    public static func readSamples(url: URL) throws -> [Float] {
        let file = try WavReader(url: url)
        return file.samples(0..<file.count)
    }
}

/// Reads a file written by `WavWriter`, a part at a time: an hour of audio does not have to fit in memory. Uses the
/// real file length, not the header, so audio written after the last header refresh is there too.
public struct WavReader {
    private let data: Data
    public let count: Int

    public init(url: URL) throws {
        data = try Data(contentsOf: url, options: .alwaysMapped)
        // The disk was full, or the device never delivered anything: no sound, but not a broken file either.
        guard data.count > WavWriter.headerSize else { count = 0; return }
        guard data.prefix(4) == Data("RIFF".utf8), data[36..<40] == Data("data".utf8) else { throw CocoaError(.fileReadCorruptFile) }
        count = (data.count - WavWriter.headerSize) / 2
    }

    public func samples(_ range: Range<Int>) -> [Float] {
        let range = range.clamped(to: 0..<count)
        return data.withUnsafeBytes { raw in
            range.map {
                Float(Int16(littleEndian: raw.loadUnaligned(fromByteOffset: WavWriter.headerSize + $0 * 2, as: Int16.self))) / 32768
            }
        }
    }
}
