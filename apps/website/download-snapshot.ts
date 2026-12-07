import { readFile } from 'node:fs/promises';
import { windowsVersions } from './src/content/windows-downloads.ts';

/** Supply a mirror snapshot to offline/prerelease builds. Production reads the verified public
 * pointer. A missing pointer leaves the existing Mac downloads available. */
export async function windowsReleaseSnapshot() {
  const file = process.env.ATD_WEBSITE_DOWNLOAD_MANIFEST;
  if (file) return windowsVersions(JSON.parse(await readFile(file, 'utf8')), 'latest');
  if (process.env.VERCEL_ENV !== 'production') return {};
  try {
    const result = await fetch('https://downloads.atd.best/latest.json', {
      signal: AbortSignal.timeout(5000),
    });
    return result.ok ? windowsVersions(await result.json(), 'latest') : {};
  } catch {
    return {};
  }
}
