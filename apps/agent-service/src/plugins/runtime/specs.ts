import { RuntimeFailure } from './errors.js';
import type { RuntimeSource, RuntimeSpec } from './source.js';

const keyOf = (pluginId: string, revision: string) => `${pluginId}@${revision}`;

/**
 * The runtime specs the manager starts from: each plugin's current revision as last read, and the
 * older revisions something still holds. The installed registry keeps only the current revision,
 * so a revision a run froze is remembered from the read at the run's start (`onRun`) until the run
 * and every process of it have ended; that lets old and new revisions run side by side.
 */
export class RuntimeSpecs {
  private current = new Map<string, RuntimeSpec>();
  private readonly older = new Map<string, RuntimeSpec>();
  /** Serializes reads so an older read never replaces a newer one. */
  private reading: Promise<RuntimeSpec[]> = Promise.resolve([]);

  constructor(private readonly source: RuntimeSource) {}

  /** Re-reads every installed runtime; answers the current specs. */
  read(): Promise<RuntimeSpec[]> {
    const next = this.reading.then(
      () => this.apply(),
      () => this.apply(),
    );
    this.reading = next;
    return next;
  }

  /** The current revision's spec as last read. */
  currentOf(pluginId: string): RuntimeSpec | undefined {
    return this.current.get(pluginId);
  }

  /** Every current spec as last read. */
  all(): RuntimeSpec[] {
    return [...this.current.values()];
  }

  /**
   * The spec of `pluginId` at `revision` (the current one when absent), re-read when it is not
   * known or was blocked when last read (a switch turned on announces nothing). Throws
   * `runtime_blocked` when it may not run.
   */
  async resolve(pluginId: string, revision?: string): Promise<RuntimeSpec> {
    let spec = revision === undefined ? undefined : this.known(pluginId, revision);
    if (!spec || spec.blocked !== null) {
      await this.read();
      spec = revision === undefined ? this.current.get(pluginId) : this.known(pluginId, revision);
    }
    if (!spec)
      throw new RuntimeFailure(
        'runtime_blocked',
        revision === undefined
          ? `${pluginId} has no runtime.`
          : `Revision ${revision} of ${pluginId} is no longer installed.`,
      );
    if (spec.blocked !== null) throw new RuntimeFailure('runtime_blocked', spec.blocked);
    return spec;
  }

  /** Keeps every older revision `held` names (`pluginId@revision`) and forgets the rest. */
  prune(held: ReadonlySet<string>): void {
    for (const key of this.older.keys()) if (!held.has(key)) this.older.delete(key);
  }

  /**
   * Blocks every known revision of a plugin turned off: a revision a run froze must not start
   * again either. The current one is read anew on its next use; older ones stay blocked.
   */
  block(pluginId: string, reason: string): void {
    const current = this.current.get(pluginId);
    if (current) this.current.set(pluginId, { ...current, blocked: reason, resident: false });
    for (const [key, spec] of this.older)
      if (spec.pluginId === pluginId)
        this.older.set(key, { ...spec, blocked: reason, resident: false });
  }

  /** Forgets a removed plugin. */
  forget(pluginId: string): void {
    this.current.delete(pluginId);
    for (const [key, spec] of this.older) if (spec.pluginId === pluginId) this.older.delete(key);
  }

  static key(spec: Pick<RuntimeSpec, 'pluginId' | 'revision'>): string {
    return keyOf(spec.pluginId, spec.revision);
  }

  private known(pluginId: string, revision: string): RuntimeSpec | undefined {
    const current = this.current.get(pluginId);
    return current?.revision === revision ? current : this.older.get(keyOf(pluginId, revision));
  }

  private async apply(): Promise<RuntimeSpec[]> {
    const specs = await this.source.all();
    const next = new Map(specs.map((spec) => [spec.pluginId, spec]));
    // A replaced revision stays known until `prune` finds nothing holding it.
    for (const [pluginId, spec] of this.current)
      if (next.get(pluginId)?.revision !== spec.revision)
        this.older.set(RuntimeSpecs.key(spec), spec);
    this.current = next;
    return specs;
  }
}
