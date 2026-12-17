import CoreAudio
import Foundation
import os

/// The device owns echo-aware voice activity. If either switch or observation fails, the call
/// exposes manual turns. Never infer speech from a level meter or a timeout.
final class VoiceActivity {
  let device: AudioDeviceID
  private var enabledHere = false
  private var observer: AudioObjectPropertyListenerBlock?
  let speakingFlag = OSAllocatedUnfairLock(initialState: false)
  nonisolated var speaking: Bool { speakingFlag.withLock { $0 } }

  nonisolated static var input: AudioDeviceID? {
    read(
      AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultInputDevice,
      scope: kAudioObjectPropertyScopeGlobal)
  }

  nonisolated private static func address(
    _ property: AudioObjectPropertySelector,
    scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeInput
  ) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress(
      mSelector: property, mScope: scope, mElement: kAudioObjectPropertyElementMain)
  }

  nonisolated private static func read(
    _ device: AudioDeviceID, _ property: AudioObjectPropertySelector,
    scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeInput
  ) -> UInt32? {
    var address = address(property, scope: scope)
    var size = UInt32(MemoryLayout<UInt32>.size)
    var value: UInt32 = 0
    guard AudioObjectGetPropertyData(device, &address, 0, nil, &size, &value) == noErr else {
      return nil
    }
    return value
  }

  private func enable(_ value: UInt32) -> Bool {
    var address = Self.address(kAudioDevicePropertyVoiceActivityDetectionEnable)
    var flag = value
    return AudioObjectSetPropertyData(device, &address, 0, nil, 4, &flag) == noErr
  }

  init?(device: AudioDeviceID, failed: @escaping @MainActor () -> Void) {
    self.device = device
    guard let initial = Self.read(device, kAudioDevicePropertyVoiceActivityDetectionEnable) else {
      return nil
    }
    if initial == 0 {
      guard enable(1) else { return nil }
      enabledHere = true
    }
    let selector = kAudioDevicePropertyVoiceActivityDetectionState
    var address = Self.address(selector)
    let block: AudioObjectPropertyListenerBlock = { [weak self] _, _ in
      MainActor.assumeIsolated {
        guard let self, self.observer != nil else { return }
        guard let value = Self.read(device, selector) else {
          failed()
          return
        }
        self.speakingFlag.withLock { $0 = value != 0 }
      }
    }
    guard AudioObjectAddPropertyListenerBlock(device, &address, .main, block) == noErr else {
      stop()
      return nil
    }
    observer = block
    guard let value = Self.read(device, selector) else {
      stop()
      return nil
    }
    speakingFlag.withLock { $0 = value != 0 }
  }

  func stop() {
    if let observer {
      var address = Self.address(kAudioDevicePropertyVoiceActivityDetectionState)
      AudioObjectRemovePropertyListenerBlock(device, &address, .main, observer)
      self.observer = nil
    }
    if enabledHere {
      _ = enable(0)
      enabledHere = false
    }
    speakingFlag.withLock { $0 = false }
  }
}
