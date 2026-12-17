import { detect } from '../../file-loader/sniff.js';
import { VoiceFault } from '../faults.js';

/** Check the sealed RIFF envelope and frame alignment. The native player owns decoding. */
export function checkWave(bytes: Buffer, capture?: { rate: number; limitMs: number }) {
  if (
    bytes.length < 44 ||
    detect(bytes.subarray(0, 12), '').id !== 'wav' ||
    bytes.readUInt32LE(4) !== bytes.length - 8
  )
    throw new VoiceFault('format');
  let alignment = 0;
  let rate = 0;
  let dataBytes = 0;
  for (let offset = 12; offset < bytes.length;) {
    if (offset + 8 > bytes.length) throw new VoiceFault('format');
    const name = bytes.toString('latin1', offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const start = offset + 8;
    offset = start + size + (size % 2);
    if (offset > bytes.length) throw new VoiceFault('format');
    if (name === 'fmt ') {
      if (alignment || size < 16) throw new VoiceFault('format');
      const tag = bytes.readUInt16LE(start);
      const codec = tag === 0xfffe && size >= 40 ? bytes.readUInt32LE(start + 24) : tag;
      const channels = bytes.readUInt16LE(start + 2);
      rate = bytes.readUInt32LE(start + 4);
      const bits = bytes.readUInt16LE(start + 14);
      alignment = bytes.readUInt16LE(start + 12);
      if (
        (codec !== 1 && codec !== 3) ||
        (codec === 3 ? bits !== 32 : ![8, 16, 24, 32].includes(bits)) ||
        ![1, 2].includes(channels) ||
        rate < 8000 ||
        rate > 192000 ||
        alignment !== (channels * bits) / 8 ||
        bytes.readUInt32LE(start + 8) !== alignment * rate ||
        (capture && (channels !== 1 || bits !== 16 || rate !== capture.rate))
      )
        throw new VoiceFault('format');
    } else if (name === 'data') {
      if (
        !alignment ||
        dataBytes ||
        !size ||
        size % alignment ||
        (capture && size > (capture.rate * alignment * capture.limitMs) / 1000)
      )
        throw new VoiceFault('format');
      dataBytes = size;
    }
  }
  if (!dataBytes) throw new VoiceFault('format');
  return Math.round((1000 * dataBytes) / (rate * alignment));
}

/** An ID3 tag alone does not prove that the provider returned any MPEG audio. */
export function checkMp3(bytes: Buffer) {
  let start = 0;
  if (bytes.toString('latin1', 0, 3) === 'ID3') {
    if (bytes.length < 10 || detect(bytes.subarray(0, 4), '').id !== 'mp3')
      throw new VoiceFault('format');
    // ID3v2 uses four 7-bit size fields excluding the header and optional v2.4 footer.
    let size = 0;
    for (const byte of bytes.subarray(6, 10)) {
      if (byte >= 128) throw new VoiceFault('format');
      size = size * 128 + byte;
    }
    start = size + 10 + (bytes[3] === 4 && bytes.readUInt8(5) & 16 ? 10 : 0);
  }
  if (
    bytes.length - start < 24 ||
    bytes[start] !== 255 ||
    detect(bytes.subarray(start, start + 4), '').id !== 'mp3' ||
    (bytes.readUInt8(start + 2) & 12) === 12 ||
    bytes.readUInt8(start + 2) >> 4 === 15
  )
    throw new VoiceFault('format');
}
