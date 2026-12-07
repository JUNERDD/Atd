import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  resolveWindowsHostHelper,
  runWindowsRedirectedProcess,
} from '../platform/windows-host-tool.js';
import { withTempFile, type ProcessOptions, type RunProcess } from './process.js';

/** Pass regular file handles so Node creates no default-security IPC pipes for this helper. */
export const runWindowsFileHelper: RunProcess = (exe, args, options) =>
  runWindowsRedirectedProcess(exe, args, {
    ...options,
    failureMessage: 'Windows file conversion failed or timed out.',
    oversizeMessage: 'The converted output is too large.',
  });

export async function nativeFileTool(args: string[], run: RunProcess, options: ProcessOptions) {
  return run(resolveWindowsHostHelper(), args, options);
}

export function windowsJpeg(
  bytes: Uint8Array,
  extension: string,
  run: RunProcess,
  signal?: AbortSignal,
) {
  return withTempFile(bytes, extension, async (file, dir) => {
    const output = path.join(dir, 'image.jpg');
    await writeFile(output, '', { flag: 'wx', mode: 0o600 });
    await nativeFileTool(['image-jpeg', file, output], run, {
      timeoutMs: 30_000,
      maxBuffer: 1024 * 1024,
      ...(signal && { signal }),
    });
    return new Uint8Array(await readFile(output));
  });
}
