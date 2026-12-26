import Foundation

/// Streams 16 kHz mono 16-bit audio to a WAV file. The header is refreshed as audio arrives,
/// so the file stays playable if the app is killed in the middle of a recording.
public final class WavWriter {
    public static let sampleRate = 16_000
    static let headerSize = 44

    private let handle: FileHandle
    private var dataBytes = 0
    private var bytesSinceHeader = 0

    public init(url: URL) throws {
        try FileManager.default.createDirectory(
            at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        guard FileManager.default.createFile(
            atPath: url.path, contents: Self.header(dataBytes: 0), attributes: [.posixPermissions: 0o600])
        else { throw CocoaError(.fileWriteUnknown) }
        handle = try FileHandle(forWritingTo: url)
        try handle.seekToEnd()
    }

    public func append(_ samples: UnsafeBufferPointer<Int16>) throws {
        let data = Data(buffer: samples)
        try handle.write(contentsOf: data)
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

    /// Reads a file written by `WavWriter`. Uses the real file length, not the header, so audio
    /// written after the last header refresh is recovered too.
    public static func readSamples(url: URL) throws -> [Float] {
        let data = try Data(contentsOf: url)
        guard data.count > headerSize, data.prefix(4) == Data("RIFF".utf8),
              data[36..<40] == Data("data".utf8) else { throw CocoaError(.fileReadCorruptFile) }
        let count = (data.count - headerSize) / 2
        return data.withUnsafeBytes { raw in
            (0..<count).map {
                Float(Int16(littleEndian: raw.loadUnaligned(fromByteOffset: headerSize + $0 * 2, as: Int16.self))) / 32768
            }
        }
    }
}
