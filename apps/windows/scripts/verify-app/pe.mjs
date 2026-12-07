import { open } from 'node:fs/promises';

const MACHINES = new Map([
  [0x014c, 'x86'],
  [0x8664, 'x64'],
  [0xaa64, 'arm64'],
]);

/** The Machine value in a PE image's COFF header, using bounded reads. */
export async function imageArch(file) {
  const executable = await open(file, 'r');
  try {
    const dos = Buffer.alloc(64);
    const pe = Buffer.alloc(24);
    if (
      (await executable.read(dos, 0, dos.length, 0)).bytesRead !== dos.length ||
      dos.readUInt16LE(0) !== 0x5a4d ||
      dos.readUInt32LE(60) < dos.length ||
      (await executable.read(pe, 0, pe.length, dos.readUInt32LE(60))).bytesRead !== pe.length ||
      pe.readUInt32LE(0) !== 0x4550
    )
      throw new Error(`${file} is not a PE image.`);
    const machine = pe.readUInt16LE(4);
    const arch = MACHINES.get(machine);
    if (!arch) throw new Error(`${file} has unsupported PE Machine 0x${machine.toString(16)}.`);
    return arch;
  } finally {
    await executable.close();
  }
}

export async function requireArchitecture(file, ...expected) {
  const arch = await imageArch(file);
  if (!expected.includes(arch))
    throw new Error(`${file} is ${arch}; expected ${expected.join(' or ')}.`);
}
