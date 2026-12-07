/**
 * The embedded Atd for Chrome extension's checks (`Contents/Resources/chrome-extension`, copied
 * from `apps/chrome-extension/dist/release` by scripts/release/embed-components.sh; the shell copies
 * it on to the folder the person loads unpacked, ChromeExtensionFolder): its `manifest.json` and
 * `build.json` are there, the build stamp is one the channel accepts, and the manifest's `key`
 * gives the extension ID the app's host manifest admits (`AtdChromeExtensionID`). Chrome derives
 * an unpacked extension's ID from that key, so a mismatch would leave the loaded extension unable
 * to reach the native host.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

/** The extension's folder in `Contents/Resources`. */
export const CHROME_EXTENSION = 'chrome-extension';

/**
 * The extension ID Chrome derives from a manifest `key` (the public key, base64 DER): the first 32
 * hex digits of the key's SHA-256, each digit 0–f written as a letter a–p.
 */
export function extensionIdOf(key) {
  const digest = createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex');
  return Array.from(digest.slice(0, 32), (digit) =>
    String.fromCharCode('a'.charCodeAt(0) + Number.parseInt(digit, 16)),
  ).join('');
}

async function readJson(file) {
  const text = await readFile(file, 'utf8').catch((error) => {
    throw new Error(`${file} cannot be read: ${error.message}`);
  });
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${file} is not JSON.`);
  }
}

/**
 * Verifies the extension under `resources` against the app's Info.plist (`info`, read from
 * `infoFile`). Throws with the file and rule it found broken.
 */
export async function verifyChromeExtension({ resources, info, infoFile }) {
  const folder = path.join(resources, CHROME_EXTENSION);
  const manifestFile = path.join(folder, 'manifest.json');
  const stampFile = path.join(folder, 'build.json');
  const manifest = await readJson(manifestFile);
  const stamp = await readJson(stampFile);
  // The channel's schema bounds the stamp in UTF-16 code units, which `length` counts.
  if (typeof stamp?.build !== 'string' || stamp.build.length < 1 || stamp.build.length > 64)
    throw new Error(`${stampFile} must be {"build": "<1 to 64 characters>"}.`);
  if (typeof manifest?.key !== 'string' || manifest.key.length === 0)
    throw new Error(`${manifestFile} has no key, so Chrome would give the extension a random ID.`);
  const id = extensionIdOf(manifest.key);
  if (id !== info.AtdChromeExtensionID)
    throw new Error(
      `${manifestFile}'s key gives the extension ID ${id}, but ${infoFile} admits ` +
        `${JSON.stringify(info.AtdChromeExtensionID)} (AtdChromeExtensionID).`,
    );
  process.stdout.write(`${folder}: build ${stamp.build}, key gives ${id} (AtdChromeExtensionID)\n`);
}
