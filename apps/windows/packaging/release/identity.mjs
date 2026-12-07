import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';

export const maxAssetBytes = 512 * 1024 * 1024;
export const windowsArches = ['x64', 'arm64'];
export const packageName = 'com.junerdd.ai';
export const applicationId = 'Atd';
export const vpkVersion = '1.2.161';
export const packageFiles = ['Atd.Base.msix', 'Atd.Explorer.msix'];
export const bootstrap = 'resources/webview2/MicrosoftEdgeWebview2Setup.exe';
export const productFiles = [
  'Atd.exe',
  'atd-chrome-host.exe',
  'atd-computer-driver.exe',
  'atd-sandbox-helper.exe',
  'atd-install-integration.exe',
  'atd_explorer_ext.dll',
  'bin/atd.exe',
];

export function releaseVersion(version) {
  const result =
    /^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})(?:-rc\.([1-9]\d{0,4}))?$/.exec(version);
  if (!result || result.slice(1, 4).some((part) => Number(part) > 65535))
    throw new Error('Expected a Windows release version x.y.z or x.y.z-rc.N.');
  const parts = result.slice(1, 4).map(Number);
  const rc = result[4] ? Number(result[4]) : undefined;
  // A release candidate reserves revisions for base, Explorer and the optional Board.
  if (rc !== undefined && rc > 21843) throw new Error('MSIX release candidate space exhausted.');
  const first = rc === undefined ? 65532 : (rc - 1) * 3;
  return {
    parts,
    rc,
    msix: [first, first + 1, first + 2].map((revision) => [...parts, revision].join('.')),
  };
}

export function isEarlierVersion(first, second) {
  const a = releaseVersion(first);
  const b = releaseVersion(second);
  for (let i = 0; i < a.parts.length; i++) {
    if (a.parts[i] !== b.parts[i]) return a.parts[i] < b.parts[i];
  }
  return (a.rc ?? Infinity) < (b.rc ?? Infinity);
}

export function publisherId(subject) {
  // Windows derives the family publisher ID from the UTF-16LE publisher, using
  // the first 64 SHA-256 bits and its restricted base-32 alphabet.
  const prefix = createHash('sha256').update(subject, 'utf16le').digest().subarray(0, 8);
  const bits = [...prefix].map((byte) => byte.toString(2).padStart(8, '0')).join('') + '0';
  const alphabet = '0123456789abcdefghjkmnpqrstvwxyz';
  return bits
    .match(/.{5}/g)
    .map((group) => alphabet[Number.parseInt(group, 2)])
    .join('');
}

export function assetNames(version, arch) {
  releaseVersion(version);
  if (!windowsArches.includes(arch)) throw new Error('Expected Windows x64 or arm64.');
  const channel = `win-${arch}`;
  const stem = `Atd-${version}-${channel}`;
  return {
    channel,
    setup: `${stem}-Setup.exe`,
    catalog: `${stem}.cat`,
    trust: `${stem}.trust.json`,
    feed: `releases.${channel}.json`,
    legacy: `RELEASES-${channel}`,
    lock: `addons-win32-${arch}.lock.json`,
    receipt: `windows-${arch}.manifest.json`,
  };
}

const uniquePublicProfile =
  /^1\.3\.6\.1\.4\.1\.311\.97\.(?:[2-9]|[1-9][0-9]+)(?:\.(?:0|[1-9][0-9]*))+$/;

export function releaseSigner(environment) {
  const subject = environment.ATD_AZURE_PUBLISHER_SUBJECT;
  const eku = environment.ATD_AZURE_PROFILE_EKU;
  const root = environment.ATD_AZURE_ROOT_SHA256;
  if (!subject?.startsWith('CN=') || [...subject].some((character) => character.charCodeAt(0) < 32))
    throw new Error('The approved Azure publisher subject must be configured.');
  if (typeof eku !== 'string' || eku.trim() !== eku || !uniquePublicProfile.test(eku))
    throw new Error('The unique Azure Public Trust certificate profile EKU must be configured.');
  if (!/^[a-f0-9]{64}$/.test(root ?? ''))
    throw new Error('The approved Azure root DER SHA-256 must be configured.');
  return { subject, eku, root };
}

export async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

export async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf8'));
}
