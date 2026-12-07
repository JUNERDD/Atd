import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { maxAssetBytes } from './identity.mjs';

export const repo = fileURLToPath(new URL('../../../../', import.meta.url));
const verifier = fileURLToPath(new URL('./verify-signer.ps1', import.meta.url));

export function run(
  command,
  args,
  { capture = false, timeout = 45 * 60_000, exit = 0, ...options } = {},
) {
  return new Promise((resolve, reject) => {
    const signal = AbortSignal.timeout(timeout);
    const child = spawn(command, args, {
      cwd: repo,
      signal,
      windowsHide: true,
      stdio: ['ignore', capture ? 'pipe' : 'inherit', 'inherit'],
      ...options,
    });
    let stdout = '';
    child.stdout?.setEncoding('utf8').on('data', (chunk) => {
      stdout += chunk;
    });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (code === exit) resolve(stdout);
      else reject(new Error(`${command} exited with ${signal ?? code}`));
    });
  });
}

export async function checkedAsset(file) {
  const info = await stat(file);
  if (!info.isFile() || info.size === 0 || info.size >= maxAssetBytes)
    throw new Error(`Release asset must be a nonempty file smaller than 512 MiB: ${file}`);
  return info.size;
}

export async function download(
  url,
  destination,
  { optional = false, limit = maxAssetBytes, follow = false } = {},
) {
  const response = await fetch(url, {
    redirect: follow ? 'follow' : 'error',
    signal: AbortSignal.timeout(15 * 60_000),
  });
  if (response.status === 404 && optional) return false;
  if (!response.ok || !response.body || new URL(response.url).protocol !== 'https:')
    throw new Error(`Download failed for ${url}: ${response.status}`);
  if (Number(response.headers.get('content-length')) >= limit)
    throw new Error(`Download exceeds the asset size limit: ${url}`);
  await mkdir(path.dirname(destination), { recursive: true });
  let received = 0;
  const bounded = new Transform({
    transform(chunk, _encoding, callback) {
      received += chunk.length;
      if (received >= limit) callback(new Error(`Download exceeds the asset size limit: ${url}`));
      else callback(null, chunk);
    },
  });
  try {
    await pipeline(
      Readable.fromWeb(response.body),
      bounded,
      createWriteStream(destination, { flags: 'wx' }),
    );
    await checkedAsset(destination);
  } catch (error) {
    await rm(destination, { force: true });
    throw error;
  }
  return true;
}

export async function verifySigner(file, { leaf, microsoft = false, vendor = false } = {}) {
  const output = await run(
    'pwsh.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-File',
      verifier,
      '-File',
      file,
      ...(leaf ? ['-Leaf', leaf] : []),
      ...(microsoft ? ['-Microsoft'] : []),
      ...(vendor ? ['-Vendor'] : []),
    ],
    { capture: true },
  );
  process.stdout.write(output);
  const matches = [...output.matchAll(/^ATD-Signer-SHA256=([a-f0-9]{64})\r?$/gm)];
  if (matches.length !== 1) throw new Error(`Missing signer evidence for ${file}`);
  return matches[0][1];
}

export function verifyMember(catalog, file) {
  return run('signtool.exe', ['verify', '/pa', '/tw', '/c', catalog, '/hash', 'SHA256', file]);
}
