import AudioToolbox
import Foundation

/// WAV for file transcription is finalized in memory. AudioFile owns the container headers.
nonisolated enum VoiceWave {
  static func encode(_ pcm: Data, rate: Int) -> Data {
    let store = NSMutableData()
    var audio: AudioFileID?
    var format = AudioStreamBasicDescription(
      mSampleRate: Double(rate), mFormatID: kAudioFormatLinearPCM,
      mFormatFlags: kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked, mBytesPerPacket: 2,
      mFramesPerPacket: 1, mBytesPerFrame: 2, mChannelsPerFrame: 1, mBitsPerChannel: 16,
      mReserved: 0)
    let status = AudioFileInitializeWithCallbacks(
      Unmanaged.passUnretained(store).toOpaque(),
      { context, offset, count, bytes, read in
        let data = Unmanaged<NSMutableData>.fromOpaque(context).takeUnretainedValue()
        guard offset >= 0, offset <= data.length else { return kAudioFileUnspecifiedError }
        let size = min(data.length - Int(offset), Int(count))
        bytes.copyMemory(from: data.bytes.advanced(by: Int(offset)), byteCount: size)
        read.pointee = UInt32(size)
        return noErr
      },
      { context, offset, count, bytes, written in
        guard offset >= 0, offset + Int64(count) <= 4 * 1024 * 1024 else {
          return kAudioFileUnspecifiedError
        }
        let data = Unmanaged<NSMutableData>.fromOpaque(context).takeUnretainedValue()
        data.length = max(data.length, Int(offset) + Int(count))
        data.mutableBytes.advanced(by: Int(offset)).copyMemory(from: bytes, byteCount: Int(count))
        written.pointee = count
        return noErr
      },
      { context in

        return Int64(Unmanaged<NSMutableData>.fromOpaque(context).takeUnretainedValue().length)
      },
      { context, size in
        guard size >= 0, size <= 4 * 1024 * 1024 else { return kAudioFileUnspecifiedError }
        Unmanaged<NSMutableData>.fromOpaque(context).takeUnretainedValue().length = Int(size)
        return noErr
      }, kAudioFileWAVEType, &format, [], &audio)
    guard status == noErr, let audio else { return Data() }
    var count = UInt32(pcm.count)
    let status2 = pcm.withUnsafeBytes { raw -> OSStatus in
      guard let base = raw.baseAddress else { return kAudioFileUnspecifiedError }
      return AudioFileWriteBytes(audio, false, 0, &count, base)
    }
    let finish = AudioFileClose(audio)
    guard status2 == noErr, finish == noErr, count == pcm.count else { return Data() }
    return store as Data
  }
}
