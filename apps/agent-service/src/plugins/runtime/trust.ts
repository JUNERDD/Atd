import { readFile } from 'node:fs/promises';
import {
  type PluginTrustDetails,
  type PluginTrustRequest,
  type RuntimeTier,
  type RuntimeTrustState,
} from '@atd/agent-contracts';
import { Type, type Static } from 'typebox';
import { Compile } from 'typebox/compile';
import { atomicWrite } from '../../config.js';
import { isErrnoCode } from '../../config-lock.js';
import { ConflictError } from '../../errors.js';
import type { Logger } from '../../logging.js';
import { pluginHostPath } from '../host.js';
import type { RuntimeSpec } from './source.js';

const TrustRecordSchema = Type.Object({
  runtimeContentHash: Type.String({ minLength: 1, maxLength: 128 }),
  revision: Type.String({ maxLength: 64 }),
  trustedAt: Type.String({ maxLength: 64 }),
  via: Type.Union([Type.Literal('shell'), Type.Literal('cli')]),
});
const TrustFileSchema = Type.Object({
  version: Type.Literal(1),
  trust: Type.Record(Type.String(), TrustRecordSchema),
});
type TrustFile = Static<typeof TrustFileSchema>;
const TrustFileValidator = Compile(TrustFileSchema);

/** Sources whose runtime may be trusted (D6): code the user has on disk or an agent built. */
function eligible(spec: RuntimeSpec): spec is RuntimeSpec & { runtimeContentHash: string } {
  return (
    (spec.source.kind === 'local' || spec.source.kind === 'agent') &&
    spec.runtimeContentHash !== undefined
  );
}

/**
 * The user's trust in plugin runtimes (D6, C3 v2), at `<dataDir>/plugin-host/runtime/trust.json`.
 * Trust is given only through the shell's native confirmation (or the CLI), which answers the
 * shell-only `POST /v1/admin/approvals/plugin-trust` with the hash it showed. A record binds the
 * `runtimeContentHash` it was given for: once the installed hash differs, the state is `changed`,
 * the trusted runtime is stopped and refused (never silently sandboxed, its code may rely on the
 * trusted tier) until the user trusts the new code or withdraws trust.
 */
export class RuntimeTrust {
  private file: Promise<TrustFile> | undefined;
  /** Serializes writes so a slow write never overwrites a newer one. */
  private writing: Promise<void> = Promise.resolve();

  constructor(
    private readonly dataDir: string,
    private readonly log: Logger,
  ) {}

  /** Reads the store once; an unreadable or invalid file trusts nothing and is logged. */
  load(): Promise<TrustFile> {
    this.file ??= this.read();
    return this.file;
  }

  async state(spec: RuntimeSpec): Promise<RuntimeTrustState> {
    if (!eligible(spec)) return 'notEligible';
    const record = own((await this.load()).trust, spec.pluginId);
    if (!record) return 'untrusted';
    return record.runtimeContentHash === spec.runtimeContentHash ? 'trusted' : 'changed';
  }

  /** The tier the runtime runs in; `changed` has none, so it does not start. */
  async tier(spec: RuntimeSpec): Promise<RuntimeTier | null> {
    const state = await this.state(spec);
    if (state === 'changed') return null;
    return state === 'trusted' ? 'trusted' : 'sandboxed';
  }

  /** What the shell's dialog shows; a plugin that cannot be trusted is a 400. */
  async details(spec: RuntimeSpec): Promise<PluginTrustDetails> {
    if (!eligible(spec))
      throw new TypeError('Only plugins from a local folder or built by an agent can be trusted.');
    return {
      pluginId: spec.pluginId,
      name: spec.name.slice(0, 256),
      ...(spec.version === undefined ? {} : { version: spec.version }),
      source: spec.source.kind === 'local' ? 'local' : 'agent',
      ...(spec.source.kind === 'local' ? { location: spec.source.path } : {}),
      revision: spec.revision,
      entry: spec.entry,
      runtimeContentHash: spec.runtimeContentHash,
      state: await this.state(spec),
    };
  }

  /**
   * Records the user's trust in the code the dialog showed. A hash that is no longer the
   * installed one is `approval_changed` (409): the dialog must show the new code first.
   */
  async trust(spec: RuntimeSpec, request: PluginTrustRequest): Promise<void> {
    if (!eligible(spec))
      throw new TypeError('Only plugins from a local folder or built by an agent can be trusted.');
    if (request.runtimeContentHash !== spec.runtimeContentHash)
      throw new ConflictError(
        'The plugin’s code changed since it was shown; review it again.',
        'approval_changed',
      );
    await this.update((file) => {
      file.trust[spec.pluginId] = {
        runtimeContentHash: spec.runtimeContentHash,
        revision: spec.revision,
        trustedAt: new Date().toISOString(),
        via: request.via,
      };
    });
  }

  /** Withdraws trust: the runtime runs sandboxed from its next start. */
  async withdraw(pluginId: string): Promise<boolean> {
    let had = false;
    await this.update((file) => {
      had = Object.hasOwn(file.trust, pluginId);
      delete file.trust[pluginId];
    });
    return had;
  }

  private async update(change: (file: TrustFile) => void): Promise<void> {
    const write = this.writing.then(async () => {
      const current = await this.load();
      const next: TrustFile = { version: 1, trust: { ...current.trust } };
      change(next);
      await atomicWrite(pluginHostPath(this.dataDir, 'runtime', 'trust.json'), next);
      this.file = Promise.resolve(next);
    });
    this.writing = write.catch(() => undefined);
    return write;
  }

  private async read(): Promise<TrustFile> {
    const file = pluginHostPath(this.dataDir, 'runtime', 'trust.json');
    const empty: TrustFile = { version: 1, trust: {} };
    try {
      const parsed: unknown = JSON.parse(await readFile(file, 'utf8'));
      if (TrustFileValidator.Check(parsed)) return parsed;
      this.log.warn('Plugin runtime trust is invalid; no runtime is trusted.', { file });
    } catch (error) {
      if (isErrnoCode(error, 'ENOENT')) return empty;
      this.log.warn('Plugin runtime trust could not be read; no runtime is trusted.', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return empty;
  }
}

function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}
