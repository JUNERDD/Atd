import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Type, type Static } from 'typebox';
import {
  Identifier,
  parse,
  VoiceConnectionSchema,
  type VoiceConnection,
  type CreateVoiceConnectionRequest,
  type UpdateVoiceConnectionRequest,
  type VoiceFaultCode,
  type VoiceSettings,
} from '@atd/agent-contracts';
import { atomicWrite, type ServiceConfig } from '../config.js';
import { isErrnoCode } from '../config-lock.js';
import { KeyringBackend, KeyringUnavailable } from '../credentials/keyring.js';
import { withCredentialLock } from '../credentials/service-store.js';
import { ConflictError } from '../errors.js';
import type { SettingsStore } from '../settings/store.js';
import { baseURL, validateProfiles } from './catalog.js';
import { VoiceFault } from './faults.js';

const strict = { additionalProperties: false };
const credentialSchema = Type.Object(
  {
    destination: Identifier,
    secret: Type.String({ minLength: 1, maxLength: 4096, pattern: '^[!-~]+$' }),
  },
  strict,
);

// Bind the account itself to the endpoint. A restored or edited metadata file cannot retarget a key.
function destination(connection: Pick<VoiceConnection, 'provider' | 'endpoint'>) {
  return createHash('sha256')
    .update(JSON.stringify([connection.provider, baseURL(connection)]))
    .digest('hex');
}

const fileSchema = Type.Object(
  {
    version: Type.Literal(1),
    serviceId: Identifier,
    rows: Type.Array(
      Type.Object(
        { connection: VoiceConnectionSchema, generation: Type.Union([Identifier, Type.Null()]) },
        strict,
      ),
      { maxItems: 64 },
    ),
    pending: Type.Array(Type.String({ pattern: '^voice:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$' }), {
      maxItems: 256,
    }),
    grants: Type.Array(Type.Object({ id: Identifier, digest: Identifier }, strict), {
      maxItems: 512,
    }),
  },
  strict,
);
type Data = Static<typeof fileSchema>;
type Change = CreateVoiceConnectionRequest | UpdateVoiceConnectionRequest;
function account(id: string, generation: string) {
  return 'voice:' + id + ':' + generation;
}

/** One atomic metadata commit owns both the active key generations and the cleanup journal. */
export class VoiceStore {
  private readonly file: string;
  private data: Data;
  readonly keyring: KeyringBackend;
  constructor(
    readonly config: ServiceConfig,
    readonly settings: SettingsStore,
    private readonly revoked: (id: string) => void,
    private readonly changed: () => void,
  ) {
    this.file = path.join(config.paths.root, 'voice.json');
    this.keyring = new KeyringBackend(config.serviceId);
    this.data = { version: 1, serviceId: config.serviceId, rows: [], pending: [], grants: [] };
  }
  async load() {
    try {
      const data = parse(fileSchema, JSON.parse(await readFile(this.file, 'utf8')));
      if (data.serviceId !== this.config.serviceId) throw new VoiceFault('permission');
      this.data = data;
    } catch (error) {
      if (!isErrnoCode(error, 'ENOENT')) throw error;
    }
    await this.reconcile();
    if (this.data.pending.length) await this.cleanup();
  }
  private async reconcile() {
    await this.settings.reconcileVoice((id, revision) =>
      this.list().some((c) => c.id === id && c.revision === revision && c.hasCredential),
    );
  }
  validate(voice: VoiceSettings) {
    for (const choice of [voice.input, voice.output, voice.call]) {
      if (choice?.kind !== 'connection') continue;
      const row = this.list().find(
        (c) => c.id === choice.id && c.revision === choice.configRevision,
      );
      if (!row?.hasCredential || !row.profiles.some((p) => p.capability === choice.capability))
        throw new ConflictError('Voice connection unavailable.');
      validateProfiles(row);
    }
  }
  list() {
    return this.data.rows.map((row) => row.connection);
  }
  run<T>(action: () => Promise<T>) {
    return withCredentialLock(this.file, action);
  }
  private async commit(data: Data, signal?: AbortSignal) {
    signal?.throwIfAborted();
    await atomicWrite(this.file, parse(fileSchema, data));
    // A cancellation can arrive while the atomic write is syncing. Restore the previous
    // snapshot under the same lock, before publishing a successful trial to readers.
    if (signal?.aborted) {
      await atomicWrite(this.file, this.data);
      signal.throwIfAborted();
    }
    this.data = data;
  }
  private async cleanup() {
    const pending: string[] = [];
    for (const entry of this.data.pending) {
      if (
        this.data.rows.some(
          ({ connection, generation }) =>
            generation && entry === account(connection.id, generation),
        )
      )
        continue;
      try {
        await this.keyring.delete(entry);
      } catch {
        pending.push(entry);
      }
    }
    if (pending.length !== this.data.pending.length) await this.commit({ ...this.data, pending });
  }
  async secret(connection: VoiceConnection, signal: AbortSignal) {
    const row = this.data.rows.find((r) => r.connection === connection);
    if (row?.generation) {
      const raw = await this.keyring
        .get(account(connection.id, row.generation), signal)
        .catch((error: unknown) => {
          if (error instanceof KeyringUnavailable) throw new VoiceFault('credential');
          throw error;
        });
      if (raw) {
        const record = parse(credentialSchema, JSON.parse(raw));
        if (record.destination === destination(connection)) return record.secret;
      }
    }
    throw new VoiceFault('credential');
  }
  hasGrant(id: string, digest: string) {
    return this.data.grants.some((g) => g.id === id && g.digest === digest);
  }
  async grant(id: string, digest: string | null) {
    const grants = this.data.grants.filter(
      (g) => g.id !== id || (digest !== null && g.digest !== digest),
    );
    if (digest) grants.push({ id, digest });
    else this.revoked(id);
    await this.commit({ ...this.data, grants });
  }
  async verify(
    id: string,
    revision: number,
    profileId: string,
    error?: VoiceFaultCode,
    signal?: AbortSignal,
  ) {
    await this.run(async () => {
      const data = structuredClone(this.data);
      const row = data.rows.find(
        (r) => r.connection.id === id && r.connection.revision === revision,
      );
      if (!row?.connection.state.some((s) => s.profileId === profileId))
        throw new VoiceFault('unavailable');
      row.connection.state = row.connection.state.map((s) =>
        s.profileId !== profileId
          ? s
          : error
            ? { profileId, status: 'failed', error }
            : { profileId, status: 'verified' },
      );
      await this.commit(data, signal);
      this.changed();
    });
  }
  change(request: Change | null, id: string = randomUUID(), expectedRevision?: number) {
    return this.run(async () => {
      const old = this.data.rows.find((r) => r.connection.id === id);
      if (old?.connection.revision !== expectedRevision || (!old && !request))
        throw new ConflictError('Voice connection changed.');
      let generation = old?.generation ?? null;
      let connection: VoiceConnection | undefined;
      let prepared: string | undefined;
      if (request) {
        validateProfiles(request);
        const { provider, endpoint, label, profiles, credential } = request;
        if (
          credential.action === 'keep' &&
          old &&
          (old.connection.provider !== provider || baseURL(old.connection) !== baseURL(request))
        )
          throw new TypeError('Replace the voice key when changing destinations.');
        if (credential.action === 'replace') {
          generation = randomUUID();
          prepared = account(id, generation);
        } else if (credential.action === 'remove') generation = null;
        connection = {
          id,
          revision: (expectedRevision ?? 0) + 1,
          label: label.trim(),
          provider,
          endpoint,
          profiles,
          hasCredential: !!generation,
          state: profiles.map((p) => ({ profileId: p.id, status: 'unverified' })),
        };
      }
      if (old) this.revoked(id);
      try {
        // Journal first. A crash between keyring.set and the switch leaves only an orphan for cleanup.
        if (prepared && request?.credential.action === 'replace') {
          await this.commit({ ...this.data, pending: [...this.data.pending, prepared] });
          await this.keyring.set(
            prepared,
            JSON.stringify({
              destination: destination(request),
              secret: request.credential.secret,
            }),
          );
        }
        const pending = this.data.pending.filter((item) => item !== prepared);
        if (old?.generation && (!connection || old.generation !== generation))
          pending.push(account(id, old.generation));
        const rows = this.data.rows.filter((r) => r.connection.id !== id);
        if (connection) rows.push({ connection, generation });
        await this.commit({
          ...this.data,
          rows,
          pending,
          grants: this.data.grants.filter((g) => g.id !== id),
        });
        await this.reconcile();
        this.changed();
        return connection;
      } finally {
        await this.cleanup();
      }
    });
  }
}
