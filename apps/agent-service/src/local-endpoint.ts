import { lookup } from 'node:dns/promises';
import { captureStorageCommand } from './windows-storage-process.js';

/** A creation FILETIME identifies the process instance across reuse of its numeric PID. */
export async function windowsProcessCreated(pid: number): Promise<string> {
  const created = await captureStorageCommand('process-created', [String(pid)]);
  if (!/^[1-9][0-9]{1,19}$/.test(created))
    throw new Error('Invalid Windows process creation time.');
  return created;
}

/** Accept the exact origin spellings published by a local T1 service or its prior versions. */
export function endpointOrigin(endpoint: { host: string; port: number; url: string }): URL | null {
  const { host, port, url } = endpoint;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (!['127.0.0.1', '::1', 'localhost'].includes(host)) return null;
  const match = /^http:\/\/(127\.0\.0\.1|\[::1\]|localhost)(?::([1-9][0-9]{0,4}))?\/?$/.exec(url);
  if (!match || match[0] !== url || Number(match[2] ?? 80) !== port) return null;
  const name = match[1] === '[::1]' ? '::1' : match[1];
  // When asked to listen on localhost, Fastify publishes the actual bound numeric address.
  if (host !== name && !(host === 'localhost' && (name === '::1' || name === '127.0.0.1')))
    return null;
  return new URL(url);
}

/** Fetch the checked IP directly, including when an older endpoint uses a localhost hostname. */
export async function loopbackOrigin(endpoint: {
  host: string;
  port: number;
  url: string;
}): Promise<string | null> {
  const address = endpointOrigin(endpoint);
  if (!address) return null;
  if (address.hostname === 'localhost') {
    const { address: ip } = await lookup('localhost');
    if (ip !== '::1' && ip !== '127.0.0.1') return null;
    address.hostname = ip === '::1' ? '[::1]' : ip;
  }
  return address.origin;
}
