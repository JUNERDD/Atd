import { readFile } from 'node:fs/promises';
import { Type, type Static } from 'typebox';
import { parse } from '@atd/agent-contracts';
import { atomicWrite } from '../config.js';
import { isErrnoCode } from '../config-lock.js';
import { pluginHostPath } from './host.js';

/**
 * The record of moving user apps into plugins (C38 §5): `<dataDir>/plugin-host/apps-migration.json`,
 * `{ version: 1, apps: { [appId]: entry } }`, written by the migrator alone after every change of
 * an entry. An entry's `state`:
 * - `in-progress`: written before the app's first step. A pass that finds it (the service stopped
 *   mid-app, or the app's rollback did not finish) undoes the app before anything else.
 * - `migrated`: the commit point, written after the app's last step; the app is never touched
 *   again, and the legacy directory (minus its moved parts) stays as the backup.
 * - `failed`: the app was undone and is a legacy app; `error` says why.
 *
 * `attempts` counts the attempts started, so a failure records the previous count plus one and an
 * interrupted attempt is counted once, however often its undo has to be repeated. `appRevision`
 * is the legacy build revision (`app.json` `revision`) the attempt read, `at` the entry's last
 * write.
 */
const AppMigrationEntrySchema = Type.Object(
  {
    state: Type.Union([
      Type.Literal('in-progress'),
      Type.Literal('migrated'),
      Type.Literal('failed'),
    ]),
    attempts: Type.Integer({ minimum: 1 }),
    at: Type.String(),
    error: Type.Optional(Type.String()),
    appRevision: Type.Integer({ minimum: 1 }),
  },
  { additionalProperties: false },
);
export type AppMigrationEntry = Static<typeof AppMigrationEntrySchema>;

const AppsMigrationFileSchema = Type.Object(
  { version: Type.Literal(1), apps: Type.Record(Type.String(), AppMigrationEntrySchema) },
  { additionalProperties: false },
);

/**
 * Attempts a failing app gets on consecutive starts for one legacy build. After that it stays a
 * legacy app (still fully usable, with the "Migration not finished" badge) and a later start
 * tries again only once its legacy build changed: a rebuild may well remove the cause, such as a
 * build over plugin-kit's size limits, while retrying the same files at every start would repeat
 * the same failure and its rollback.
 */
export const APP_MIGRATION_MAX_ATTEMPTS = 3;

/** Whether a pass attempts an app its last entry left as `failed`. */
export function retriesFailedApp(entry: AppMigrationEntry, appRevision: number): boolean {
  return entry.attempts < APP_MIGRATION_MAX_ATTEMPTS || entry.appRevision !== appRevision;
}

export class AppsMigrationMarker {
  private constructor(
    private readonly file: string,
    private readonly entries: Map<string, AppMigrationEntry>,
  ) {}

  /**
   * The marker of `dataDir`, empty when there is none. A file that does not parse throws: read as
   * empty, it would let an app half moved by an interrupted pass count as migrated.
   */
  static async read(dataDir: string): Promise<AppsMigrationMarker> {
    const file = pluginHostPath(dataDir, 'apps-migration.json');
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch (error) {
      if (isErrnoCode(error, 'ENOENT')) return new AppsMigrationMarker(file, new Map());
      throw error;
    }
    const { apps } = parse(AppsMigrationFileSchema, JSON.parse(text));
    return new AppsMigrationMarker(file, new Map(Object.entries(apps)));
  }

  entry(appId: string): AppMigrationEntry | undefined {
    return this.entries.get(appId);
  }

  /** Records `entry` for `appId`, stamped now, and writes the whole marker before answering. */
  async set(appId: string, entry: Omit<AppMigrationEntry, 'at'>): Promise<void> {
    this.entries.set(appId, { ...entry, at: new Date().toISOString() });
    await atomicWrite(this.file, { version: 1, apps: Object.fromEntries(this.entries) });
  }
}
