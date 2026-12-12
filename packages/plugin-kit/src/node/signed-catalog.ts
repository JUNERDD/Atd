import { createHash, randomUUID } from 'node:crypto';
import { access, link, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Updater } from 'tuf-js';
import { createMutex } from './mutex.js';

export const MAX_CATALOG_BYTES = 4 * 1024 * 1024;

export interface SignedCatalogOptions {
  /** A repository origin (or test server), serving metadata/ and targets/. */
  url: string;
  mirrorUrl?: string;
  /** The trusted root distributed with the client, never downloaded from the repository. */
  trustedRoot: Uint8Array;
  cacheDir: string;
}

export interface SignedCatalogSnapshot {
  readCatalog(): Promise<Buffer>;
  checkPackage(target: string, integrity: string, maxBytes: number): Promise<void>;
  downloadPackage(target: string, integrity: string, maxBytes: number, file: string): Promise<void>;
}

function baseUrl(raw: string): URL {
  const url = new URL(raw);
  if (
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname))) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error('A signed plugin catalog requires HTTPS or a loopback test server.');
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url;
}

async function seedRoot(file: string, bytes: Uint8Array): Promise<void> {
  try {
    await access(file);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const staged = `${file}.${randomUUID()}`;
  try {
    await writeFile(staged, bytes, { flag: 'wx' });
    await link(staged, file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
  } finally {
    await rm(staged, { force: true });
  }
}

/** Serializes refreshes so the persisted TUF metadata also protects subsequent client instances. */
export class SignedPluginCatalog {
  private readonly mutex = createMutex();
  private readonly origin: URL;
  private readonly mirror: URL | undefined;
  private readonly metadataDir: string;
  private readonly catalogFile: string;

  constructor(private readonly options: SignedCatalogOptions) {
    this.origin = baseUrl(options.url);
    this.mirror = options.mirrorUrl ? baseUrl(options.mirrorUrl) : undefined;
    const namespace = createHash('sha256').update(this.origin.href).update(options.trustedRoot);
    this.metadataDir = path.join(options.cacheDir, namespace.digest('hex'));
    this.catalogFile = path.join(this.metadataDir, 'catalog.target');
  }

  readCatalog(): Promise<Buffer> {
    return this.withSnapshot((snapshot) => snapshot.readCatalog());
  }

  /** Reads the last downloaded index for display only, without refreshing its trust metadata. */
  readCachedCatalogForDisplay(): Promise<Buffer> {
    return this.mutex.run(() => readFile(this.catalogFile));
  }

  withSnapshot<T>(action: (snapshot: SignedCatalogSnapshot) => Promise<T>): Promise<T> {
    return this.mutex.run(async () => {
      await mkdir(this.metadataDir, { recursive: true });
      await seedRoot(path.join(this.metadataDir, 'root.json'), this.options.trustedRoot);
      const { Updater } = await import('tuf-js');
      let activeOrigin = this.origin;
      let verified = new Updater(this.updaterOptions(activeOrigin));
      try {
        await verified.refresh();
      } catch (error) {
        if (!this.mirror) throw error;
        // Use the same persisted trust state so a mirror cannot replay an older snapshot.
        activeOrigin = this.mirror;
        verified = new Updater(this.updaterOptions(activeOrigin));
        await verified.refresh();
      }
      const backup =
        activeOrigin === this.origin && this.mirror
          ? new URL('targets/', this.mirror).href
          : undefined;
      return action(snapshotOf(verified, this.catalogFile, backup));
    });
  }

  private updaterOptions(origin: URL) {
    return {
      metadataDir: this.metadataDir,
      metadataBaseUrl: new URL('metadata/', origin).href,
      targetBaseUrl: new URL('targets/', origin).href,
      config: { fetchTimeout: 10_000, fetchRetry: false },
    };
  }
}

function snapshotOf(updater: Updater, catalogFile: string, backup?: string): SignedCatalogSnapshot {
  async function target(name: string, maxBytes: number) {
    const entry = await updater.getTargetInfo(name);
    if (!entry) throw new Error(`The signed catalog does not publish "${name}".`);
    if (!Number.isSafeInteger(entry.length) || entry.length < 1 || entry.length > maxBytes)
      throw new Error(`The signed target "${name}" exceeds the allowed size.`);
    return entry;
  }

  async function packageTarget(name: string, integrity: string, maxBytes: number) {
    const entry = await target(name, maxBytes);
    const sha512 = entry.hashes.sha512;
    if (
      !sha512 ||
      !/^[a-f0-9]{128}$/.test(sha512) ||
      `sha512-${Buffer.from(sha512, 'hex').toString('base64')}` !== integrity
    )
      throw new Error(`The signed digest for "${name}" differs from the catalog.`);
    return entry;
  }

  async function download(entry: Awaited<ReturnType<typeof target>>, file: string) {
    try {
      return await updater.downloadTarget(entry, file);
    } catch (error) {
      if (!backup) throw error;
      return updater.downloadTarget(entry, file, backup);
    }
  }

  return {
    async readCatalog() {
      const entry = await target('catalog.json', MAX_CATALOG_BYTES);
      const file =
        (await updater.findCachedTarget(entry, catalogFile)) ??
        (await download(entry, catalogFile));
      return readFile(file);
    },
    async checkPackage(name, integrity, maxBytes) {
      await packageTarget(name, integrity, maxBytes);
    },
    async downloadPackage(name, integrity, maxBytes, file) {
      await download(await packageTarget(name, integrity, maxBytes), file);
    },
  };
}
