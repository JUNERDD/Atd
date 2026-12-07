/**
 * Host architecture probe shared by packaging and development add-on scripts.
 */
import { spawnSync } from 'node:child_process';

/**
 * The architecture this Mac runs natively, whatever architecture the calling Node runs as:
 * `hw.optional.arm64` stays 1 under Rosetta. Throws on other platforms and architectures.
 */
export function nativeHostArch() {
  if (process.platform !== 'darwin')
    throw new Error(`the native app builds on macOS only, not ${process.platform}.`);
  const probe = spawnSync('sysctl', ['-n', 'hw.optional.arm64'], { encoding: 'utf8' });
  if (probe.stdout?.trim() === '1') return 'arm64';
  if (process.arch === 'x64') return 'x64';
  throw new Error(
    `unsupported macOS architecture ${process.arch}; the app builds for arm64 or x64.`,
  );
}
