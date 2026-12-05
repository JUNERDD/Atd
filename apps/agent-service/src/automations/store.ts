import { readFile, rename, stat } from 'node:fs/promises';
import type { TSchema, Static } from 'typebox';
import { Value } from 'typebox/value';
import { parse } from '@atd/agent-contracts';
import { atomicWrite } from '../config.js';
import {
  AutomationsFileSchema,
  AutomationStateFileSchema,
  definitionsFile,
  emptyDefinitions,
  emptyState,
  stateFile,
  type AutomationsFile,
  type AutomationStateFile,
} from './files.js';
import { mergeLayer, splitLayer, withoutPlugin, type PluginLayer } from './plugin-layer.js';

/** Larger files are not read; the record bounds keep both files far below it. */
const MAX_FILE_BYTES = 64 * 1024 * 1024;

export interface AutomationData {
  definitions: AutomationsFile;
  state: AutomationStateFile;
}

type FileKey = 'definitions' | 'state';

interface Loaded<T> {
  value: T;
  problem?: string;
}

/**
 * The automations store (decision D9): `automations.json` and `state.json` in memory, changed
 * through one serialized chain of atomic writes, each validated before it is written. Loading
 * never fails: a file that cannot be read or comes from a newer version leaves the store with a
 * `problem` (the engine stays inert and the list route reports it) and an empty stand-in; the next
 * change moves the file aside as `<file>.invalid-<ms>` instead of overwriting it in place.
 *
 * Readers and changes see the saved automations merged with the plugin layer (plugin-layer.ts);
 * a change is split back before it is compared and written, so only the saved automations and the
 * person's choices for plugin automations reach the file.
 */
export class AutomationStore {
  private chain: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<() => void>();
  private layer: PluginLayer = [];
  /** What the files hold; `current` is it merged with the plugin layer. */
  private current: AutomationData;

  private constructor(
    private readonly dataDir: string,
    private saved: AutomationData,
    private readonly broken: Map<FileKey, string>,
  ) {
    this.current = this.merged(saved);
  }

  static async load(dataDir: string): Promise<AutomationStore> {
    const definitions = await readJson(
      definitionsFile(dataDir),
      AutomationsFileSchema,
      emptyDefinitions,
      'The saved automations',
    );
    const state = await readJson(
      stateFile(dataDir),
      AutomationStateFileSchema,
      emptyState,
      'The automation run history',
    );
    const broken = new Map<FileKey, string>();
    if (definitions.problem) broken.set('definitions', definitions.problem);
    if (state.problem) broken.set('state', state.problem);
    return new AutomationStore(
      dataDir,
      { definitions: definitions.value, state: state.value },
      broken,
    );
  }

  /**
   * The current files with the plugin layer merged in. Callers treat them as read-only and change
   * them through `change`.
   */
  get data(): AutomationData {
    return this.current;
  }

  /** The plugin automations listed now. */
  get pluginLayer(): PluginLayer {
    return this.layer;
  }

  /** Whether `id` is a plugin automation nobody has set up yet (`needsConfiguration`). */
  unconfigured(id: string): boolean {
    const source = this.layer.find((item) => item.id === id);
    return source !== undefined && !this.saved.definitions.plugins?.[source.plugin.item];
  }

  /** Why nothing fires: a file could not be read. The next change moves it aside and clears it. */
  get problem(): string | undefined {
    if (!this.broken.size) return undefined;
    const reasons = [...this.broken.values()].join(' ');
    return `${reasons} Nothing fires until the next change, which keeps the file aside as *.invalid-<time>.`.slice(
      0,
      2000,
    );
  }

  /**
   * Applies `update` to a copy of both files and writes each one that changed (a definitions
   * write bumps the file revision) or could not be read, which is moved aside first. A change
   * that changes nothing writes nothing and tells no listener. Listeners run after the writes
   * landed; a failed write changes nothing in memory.
   */
  change<T>(update: (draft: AutomationData) => T | Promise<T>): Promise<T> {
    return this.enqueue(() => this.apply(update));
  }

  /**
   * Replaces the plugin layer, telling listeners when the merged automations changed, then
   * applies `update` as a change would. While a file cannot be read the update is left out: only
   * a change of the person's moves the file aside.
   */
  setPluginLayer(layer: PluginLayer, update: (draft: AutomationData) => void): Promise<void> {
    return this.enqueue(async () => {
      this.relist(layer);
      if (!this.broken.size) await this.apply(update);
    });
  }

  /** The ids of the plugin automations of `pluginId` that were set up on this Mac. */
  setUpIds(pluginId: string): Set<string> {
    return withoutPlugin(this.saved.definitions.plugins, pluginId).ids;
  }

  /**
   * Forgets the removed plugin `pluginId`: its automations leave the layer, and the person's
   * choices for them, their run history and their notices go in one write. While a file cannot be
   * read nothing is written, as for `setPluginLayer`.
   */
  forgetPlugin(pluginId: string): Promise<void> {
    return this.enqueue(async () => {
      this.relist(this.layer.filter((source) => source.plugin.pluginId !== pluginId));
      if (this.broken.size) return;
      const { plugins, ids } = withoutPlugin(this.saved.definitions.plugins, pluginId);
      await this.apply((draft) => {
        for (const id of ids) delete draft.state.automations[id];
        draft.state.notices = draft.state.notices.filter(
          ({ automationId }) => !ids.has(automationId),
        );
      }, plugins);
    });
  }

  /** Runs `listener` after each change landed; answers the unsubscribe. */
  onChanged(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Resolves once every change queued so far has settled. */
  idle(): Promise<void> {
    return this.chain;
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.chain.then(operation);
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** Replaces the layer, telling listeners when the merged automations changed. */
  private relist(layer: PluginLayer): void {
    const before = JSON.stringify(this.current.definitions);
    this.layer = layer;
    this.current = this.merged(this.saved);
    if (JSON.stringify(this.current.definitions) !== before) this.notify();
  }

  /** `local` is the person's choices for plugin automations the change starts from. */
  private async apply<T>(
    update: (draft: AutomationData) => T | Promise<T>,
    local = this.saved.definitions.plugins,
  ): Promise<T> {
    const draft = structuredClone(this.current);
    const result = await update(draft);
    const next: AutomationData = {
      definitions: splitLayer(draft.definitions, local, this.layer),
      state: draft.state,
    };
    const writeDefinitions =
      this.broken.has('definitions') ||
      JSON.stringify(next.definitions) !== JSON.stringify(this.saved.definitions);
    const writeState =
      this.broken.has('state') || JSON.stringify(next.state) !== JSON.stringify(this.saved.state);
    if (!writeDefinitions && !writeState) return result;
    if (writeDefinitions) next.definitions.revision = this.saved.definitions.revision + 1;
    const definitions = parse(AutomationsFileSchema, next.definitions);
    const state = parse(AutomationStateFileSchema, next.state);
    await this.moveAside();
    if (writeDefinitions) await atomicWrite(definitionsFile(this.dataDir), definitions);
    if (writeState) await atomicWrite(stateFile(this.dataDir), state);
    this.saved = next;
    this.current = this.merged(next);
    this.notify();
    return result;
  }

  private merged(saved: AutomationData): AutomationData {
    return { definitions: mergeLayer(saved.definitions, this.layer), state: saved.state };
  }

  private notify(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // A broken listener must not fail a change that already landed.
      }
    }
  }

  private async moveAside(): Promise<void> {
    const stamp = Date.now();
    for (const key of this.broken.keys()) {
      const file = key === 'definitions' ? definitionsFile(this.dataDir) : stateFile(this.dataDir);
      await rename(file, `${file}.invalid-${stamp}`).catch((error: unknown) => {
        if (!isMissing(error)) throw error;
      });
    }
    this.broken.clear();
  }
}

async function readJson<T extends TSchema>(
  file: string,
  schema: T,
  empty: () => Static<T>,
  label: string,
): Promise<Loaded<Static<T>>> {
  let raw: unknown;
  try {
    if ((await stat(file)).size > MAX_FILE_BYTES)
      return { value: empty(), problem: `${label} file is too large to read.` };
    raw = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (isMissing(error)) return { value: empty() };
    return { value: empty(), problem: `${label} file could not be read.` };
  }
  if (Value.Check(schema, raw)) return { value: raw };
  return { value: empty(), problem: `${label} file is damaged or from a newer version.` };
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
