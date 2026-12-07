import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { ChildLaunchSpec } from './child.js';

const MAX_UNREAD_BYTES = 32 * 1024 * 1024;
const RECLAIM_BYTES = 8 * 1024 * 1024;
const READ_BYTES = 64 * 1024;
type OutputName = 'stdout' | 'stderr';

export function readWindowsOutput(file: string, reclaim: (from: number, through: number) => void) {
  const fd = fs.openSync(file, 'r');
  let position = 0;
  let reclaimed = 0;
  return {
    read(write: (data: Buffer) => boolean, budget: number, final = false) {
      const size = fs.fstatSync(fd).size;
      if (!Number.isSafeInteger(size) || size < position)
        throw new Error('The sandbox output stream has an invalid file offset.');
      if (size - position > MAX_UNREAD_BYTES)
        throw new Error(
          'The sandbox child exceeded its 32 MiB unread output limit for one stream.',
        );
      const until = Math.min(size, position + budget);
      while (position < until) {
        const data = Buffer.allocUnsafe(Math.min(until - position, READ_BYTES));
        const read = fs.readSync(fd, data, 0, data.length, position);
        if (read === 0) break;
        position += read;
        if (!write(data.subarray(0, read)) && !final) break;
      }
      const through = Math.floor(position / RECLAIM_BYTES) * RECLAIM_BYTES;
      if (!final && through > reclaimed) {
        // The callback can fail. Advance only after native reclamation succeeds.
        reclaim(reclaimed, through);
        reclaimed = through;
      }
    },
    close: () => fs.closeSync(fd),
  };
}

export function windowsSpool(spec: ChildLaunchSpec, directory: string) {
  const id = path.basename(directory).slice('launch-'.length);
  const reclaim = (stream: OutputName, from: number, through: number) => {
    const result = spawnSync(
      spec.command,
      ['spool-reclaim', id, stream, String(from), String(through)],
      {
        env: { LOCALAPPDATA: spec.env.LOCALAPPDATA, SystemRoot: spec.env.SystemRoot },
        stdio: 'ignore',
        timeout: 5_000,
        windowsHide: true,
        killSignal: 'SIGKILL',
      },
    );
    if (result.error) throw result.error;
    if (result.status !== 0)
      throw new Error(`The Windows sandbox output helper failed (exit ${result.status}).`);
  };
  return {
    create(stream: OutputName) {
      const file = path.join(directory, stream);
      const fd = fs.openSync(file, 'ax', 0o600);
      try {
        const reader = readWindowsOutput(file, (from, through) => reclaim(stream, from, through));
        return { fd, ...reader };
      } catch (error) {
        fs.closeSync(fd);
        throw error;
      }
    },
  };
}
