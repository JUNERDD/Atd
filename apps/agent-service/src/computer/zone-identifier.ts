import { open, writeFile } from 'node:fs/promises';

export const ZONE = 'Zone.Identifier';
const MAX_URL_BYTES = 16 * 1024;
const MAX_ZONE_BYTES = 2 * MAX_URL_BYTES + 128;

function sourceUrl(value: string): string | null {
  if (!value || /[\r\n\0]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    return Buffer.byteLength(url.href) <= MAX_URL_BYTES ? url.href : null;
  } catch {
    return null;
  }
}

export function zoneIdentifier(source: string, origin: string): string {
  const host = sourceUrl(source);
  const referrer = sourceUrl(origin);
  return [
    '[ZoneTransfer]',
    'ZoneId=3',
    ...(referrer ? ['ReferrerUrl=' + referrer] : []),
    ...(host ? ['HostUrl=' + host] : []),
    '',
  ].join('\r\n');
}

export async function writeZone(file: string, value: string): Promise<void> {
  await writeFile(file + ':' + ZONE, value, 'utf8');
}

export async function readZone(file: string): Promise<string | null> {
  const handle = await open(file + ':' + ZONE, 'r').catch(() => null);
  if (!handle) return null;
  let text: string;
  try {
    const { size } = await handle.stat();
    if (size <= 0 || size > MAX_ZONE_BYTES) return null;
    const data = Buffer.alloc(size + 1);
    let length = 0;
    while (length < data.length) {
      const { bytesRead } = await handle.read(data, length, data.length - length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length !== size) return null;
    text = data.toString('utf8', 0, length);
  } finally {
    await handle.close();
  }
  // Accept precisely the trusted worker format. Duplicate sections/ZoneIds could lower the mark.
  return /^\[ZoneTransfer\]\r\nZoneId=3\r\n(?:ReferrerUrl=https?:\/\/[^\r\n]+\r\n)?(?:HostUrl=https?:\/\/[^\r\n]+\r\n)?$/.test(
    text,
  )
    ? text
    : null;
}
