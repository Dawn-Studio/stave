import CoreAudio
import FlowCore
import Foundation

struct InputDevice {
    let id: AudioDeviceID
    let uid: String
    let name: String
    let transport: UInt32

    var isBluetooth: Bool {
        transport == kAudioDeviceTransportTypeBluetooth || transport == kAudioDeviceTransportTypeBluetoothLE
    }
    var isBuiltIn: Bool { transport == kAudioDeviceTransportTypeBuiltIn }
    /// Loopback drivers such as BlackHole and combined devices: usually silent as a microphone.
    var isVirtual: Bool {
        transport == kAudioDeviceTransportTypeVirtual || transport == kAudioDeviceTransportTypeAggregate
            || transport == kAudioDeviceTransportTypeAutoAggregate
    }
}

func check(_ status: OSStatus, _ what: String) throws {
    guard status == noErr else { throw Track.Failure("Could not \(what) (error \(status))") }
}

enum AudioDevices {
    private static func address(
        _ selector: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal
    ) -> AudioObjectPropertyAddress {
        AudioObjectPropertyAddress(mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
    }

    private static func string(_ id: AudioObjectID, _ selector: AudioObjectPropertySelector) -> String? {
        var address = address(selector)
        var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
        var value: Unmanaged<CFString>?
        guard AudioObjectGetPropertyData(id, &address, 0, nil, &size, &value) == noErr else { return nil }
        return value?.takeRetainedValue() as String?
    }

    private static func number(_ id: AudioObjectID, _ selector: AudioObjectPropertySelector) -> UInt32? {
        var address = address(selector)
        var size = UInt32(MemoryLayout<UInt32>.size)
        var value: UInt32 = 0
        return AudioObjectGetPropertyData(id, &address, 0, nil, &size, &value) == noErr ? value : nil
    }

    /// Whether an app is using the output device.
    static var isPlaying: Bool {
        number(AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultOutputDevice)
            .flatMap { number($0, kAudioDevicePropertyDeviceIsRunningSomewhere) } == 1
    }

    static func inputs() -> [InputDevice] {
        let system = AudioObjectID(kAudioObjectSystemObject)
        var address = address(kAudioHardwarePropertyDevices)
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(system, &address, 0, nil, &size) == noErr else { return [] }
        var ids = [AudioDeviceID](repeating: 0, count: Int(size) / MemoryLayout<AudioDeviceID>.size)
        guard AudioObjectGetPropertyData(system, &address, 0, nil, &size, &ids) == noErr else { return [] }
        return ids.compactMap { id in
            var streams = Self.address(kAudioDevicePropertyStreams, kAudioDevicePropertyScopeInput)
            var streamSize: UInt32 = 0
            guard AudioObjectGetPropertyDataSize(id, &streams, 0, nil, &streamSize) == noErr, streamSize > 0,
                  let uid = string(id, kAudioDevicePropertyDeviceUID),
                  let name = string(id, kAudioObjectPropertyName) else { return nil }
            return InputDevice(
                id: id, uid: uid, name: name, transport: number(id, kAudioDevicePropertyTransportType) ?? 0)
        }
    }

    /// The chosen device if connected. Otherwise the system default, unless that is a virtual device
    /// (it records silence) or Bluetooth (using its microphone drops the headset to call quality).
    /// Those are swapped for the built-in microphone.
    static func resolve(preferredUID: String?) -> InputDevice? {
        let devices = inputs()
        if let preferredUID, let match = devices.first(where: { $0.uid == preferredUID }) { return match }
        let defaultId = number(AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultInputDevice)
        let current = devices.first { $0.id == defaultId }
        if let current, !current.isBluetooth, !current.isVirtual { return current }
        return devices.first(where: \.isBuiltIn)
            ?? devices.first { !$0.isBluetooth && !$0.isVirtual }
            ?? current
    }
}
