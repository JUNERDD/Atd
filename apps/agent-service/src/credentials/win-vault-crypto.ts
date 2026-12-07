import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

const CIPHER = 'aes-256-gcm';
const HKDF_EMPTY_SALT = Buffer.alloc(32);
const HKDF_FIRST_BLOCK = Buffer.from([1]);

export interface Envelope {
  iv: string;
  tag: string;
  data: string;
}

export interface VaultState {
  version: 1;
  check: Envelope;
  entries: Record<string, Envelope>;
}

export function decodeCredentialKey(stored: string): Buffer | undefined {
  const key = Buffer.from(stored, 'base64');
  return key.length === 32 && key.toString('base64') === stored ? key : undefined;
}

export function isVaultAccount(account: string): boolean {
  return (
    /^(provider|mcp|plugin):.+$/s.test(account) && !account.includes('\0') && account.isWellFormed()
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function canonicalBase64(value: unknown, length?: number): value is string {
  if (typeof value !== 'string') return false;
  const decoded = Buffer.from(value, 'base64');
  return (
    (length === undefined || decoded.length === length) && decoded.toString('base64') === value
  );
}

function isEnvelope(value: unknown): value is Envelope {
  return (
    isObject(value) &&
    canonicalBase64(value.iv, 12) &&
    canonicalBase64(value.tag, 16) &&
    canonicalBase64(value.data)
  );
}

export function parseVault(text: string): VaultState {
  const raw: unknown = JSON.parse(text);
  if (!isObject(raw) || raw.version !== 1 || !isEnvelope(raw.check) || !isObject(raw.entries))
    throw new Error('The Windows credential vault has an invalid format.');
  const entries = Object.create(null) as VaultState['entries'];
  for (const [account, envelope] of Object.entries(raw.entries)) {
    if (!isVaultAccount(account) || !isEnvelope(envelope))
      throw new Error('The Windows credential vault contains an invalid record.');
    entries[account] = envelope;
  }
  return { version: 1, check: raw.check, entries };
}

function boundKey(master: Buffer, context: Buffer): Buffer {
  // RFC 5869 Extract and the first Expand block (one SHA-256 output). Node's hkdfSync
  // caps the info string at 1,024 bytes, shorter than some UTF-8 MCP accounts.
  const extracted = createHmac('sha256', HKDF_EMPTY_SALT).update(master).digest();
  return createHmac('sha256', extracted).update(context).update(HKDF_FIRST_BLOCK).digest();
}

export function seal(master: Buffer, context: Buffer, value: string): Envelope {
  const iv = randomBytes(12);
  const cipher = createCipheriv(CIPHER, boundKey(master, context), iv);
  cipher.setAAD(context);
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return {
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  };
}

export function unseal(master: Buffer, context: Buffer, secret: Envelope): string {
  try {
    const iv = Buffer.from(secret.iv, 'base64');
    const tag = Buffer.from(secret.tag, 'base64');
    const data = Buffer.from(secret.data, 'base64');
    const decipher = createDecipheriv(CIPHER, boundKey(master, context), iv, { authTagLength: 16 });
    decipher.setAAD(context);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    throw new Error('Windows credential vault authentication failed.');
  }
}
