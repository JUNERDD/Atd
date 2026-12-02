import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { DataStoreIdSchema, parse } from '@atd/agent-contracts';
import { Type } from 'typebox';
import { writeTextAtomic } from '../../config.js';
import { isErrnoCode } from '../../config-lock.js';
import { pluginHostPath } from '../host.js';

/**
 * The web data store of each plugin's standalone surfaces (C36 R5): one
 * `WKWebsiteDataStore(forIdentifier:)` id per plugin, an uppercase UUID the service creates on
 * first use and never changes, so a plugin's pages keep their storage across revisions, like a
 * user app's (`DataStoreIdSchema`). Kept in `<dataDir>/plugin-host/surfaces/data-stores.json`,
 * plugin id to id; an id stays after its plugin is removed, so reinstalling it keeps its storage.
 * T7 seeds a plugin migrated from a user app with the app's id (`seed`).
 */
const DataStoresFileSchema = Type.Object(
  {
    version: Type.Literal(1),
    stores: Type.Record(Type.String({ minLength: 1, maxLength: 128 }), DataStoreIdSchema),
  },
  { additionalProperties: false },
);

const own = (stores: Readonly<Record<string, string>>, pluginId: string) =>
  Object.hasOwn(stores, pluginId) ? stores[pluginId] : undefined;

export class PluginDataStores {
  private static readonly profiles = new Map<string, PluginDataStores>();
  /** Reads and writes of the file, one after the other. */
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(private readonly file: string) {}

  static for(dataDir: string): PluginDataStores {
    let stores = PluginDataStores.profiles.get(dataDir);
    if (!stores) {
      stores = new PluginDataStores(pluginHostPath(dataDir, 'surfaces', 'data-stores.json'));
      PluginDataStores.profiles.set(dataDir, stores);
    }
    return stores;
  }

  /** The plugin's data store id, created on first use. */
  id(pluginId: string): Promise<string> {
    return this.change((stores) => own(stores, pluginId) ?? randomUUID().toUpperCase(), pluginId);
  }

  /**
   * Gives `pluginId` the data store `id` (an app's, when T7 migrates it into the plugin), so its
   * pages keep that storage. Refuses to replace a different id the plugin already has, which
   * would cut its pages off from their storage.
   */
  async seed(pluginId: string, id: string): Promise<void> {
    const wanted = parse(DataStoreIdSchema, id);
    await this.change((stores) => {
      const current = own(stores, pluginId);
      if (current !== undefined && current !== wanted)
        throw new Error(`Plugin ${pluginId} already has another data store.`);
      return wanted;
    }, pluginId);
  }

  /** Sets the plugin's id to what `next` answers for the stored ids, and answers it. */
  private change(
    next: (stores: Readonly<Record<string, string>>) => string,
    pluginId: string,
  ): Promise<string> {
    const run = this.queue.then(async () => {
      const stores = await this.read();
      const id = next(stores);
      if (own(stores, pluginId) !== id)
        await writeTextAtomic(
          this.file,
          JSON.stringify({ version: 1, stores: { ...stores, [pluginId]: id } }),
        );
      return id;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** The stored ids; a file that does not parse fails rather than losing every plugin's storage. */
  private async read(): Promise<Record<string, string>> {
    let text: string;
    try {
      text = await readFile(this.file, 'utf8');
    } catch (error) {
      if (isErrnoCode(error, 'ENOENT')) return {};
      throw error;
    }
    return parse(DataStoresFileSchema, JSON.parse(text)).stores;
  }
}
