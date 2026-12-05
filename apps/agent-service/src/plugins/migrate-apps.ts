import { errorMessage } from '@atd/agent-contracts';
import type { CapabilityConsents, PluginPermissionSource } from '../capabilities/index.js';
import type { Logger } from '../logging.js';
import { AppPaths } from '../apps/paths.js';
import { AppOverlayStore } from '../apps/plugin/overlay-store.js';
import { settleAppsMigration } from './apps-migration-gate.js';
import { PluginHost } from './host.js';
import { legacyAppIds, readLegacyApp } from './migrate-apps-legacy.js';
import { AppsMigrationMarker, retriesFailedApp } from './migrate-apps-marker.js';
import { migrateApp, undoApp, type AppMigrationContext } from './migrate-apps-steps.js';

/**
 * The one-time move of user apps into `agent` plugins (plan T7.1, T7.2, T7.4; C38 §5–§6), run once
 * per service start. Each app moves on its own (migrate-apps-steps.ts) and is recorded in the
 * marker (migrate-apps-marker.ts): a failing app is undone and stays a working legacy app while
 * the others go on, and the next start retries it. A second pass changes nothing for migrated apps.
 */

export interface AppsMigrationDeps {
  dataDir: string;
  log: Logger;
  /** The live consents (`capabilityLayer.consents`): their ledger is held in memory. */
  consents: Pick<CapabilityConsents, 'decide' | 'revoke'>;
  permissions: PluginPermissionSource;
}

export interface AppsMigration {
  /** Settles with the pass: whether it migrated any app. Never rejects. */
  done: Promise<boolean>;
  /** Lets the app in progress finish or roll back, skips the rest, and waits for the pass. */
  stop(): Promise<void>;
}

/** How a pass left one app. */
type Outcome =
  /** Moved into a plugin. */
  | 'migrated'
  /** Undone after a failure; a legacy app until a later start. */
  | 'failed'
  /** Its undo did not finish; the next start completes it before trying again. */
  | 'unfinished'
  /** Left as a legacy app after `APP_MIGRATION_MAX_ATTEMPTS` failures of the same build. */
  | 'held'
  /** Already a plugin, or a record the legacy store hides too. */
  | 'skipped';

/**
 * Starts the pass for `dataDir`. It waits for the plugin host's own start-up steps (renormalizing,
 * the legacy skill move) when there is an app to migrate. Whatever happens, even when the plugin
 * host cannot be created, the pass settles the ordering gate exactly once at its end, which lets
 * the app service load.
 */
export function startAppsMigration(deps: AppsMigrationDeps): AppsMigration {
  let stopping = false;
  const done = migrateApps(deps, () => stopping)
    .then(
      (outcomes) => {
        logPass(deps.log, outcomes);
        return outcomes.migrated > 0;
      },
      (error: unknown) => {
        deps.log.warn('User apps were not moved into plugins; the next start tries again.', {
          error: errorMessage(error),
        });
        return false;
      },
    )
    .finally(() => settleAppsMigration(deps.dataDir));
  return {
    done,
    stop: async () => {
      stopping = true;
      await done;
    },
  };
}

type Outcomes = Record<Outcome, number>;

function logPass(log: Logger, outcomes: Outcomes): void {
  const { migrated, failed, unfinished, held } = outcomes;
  if (migrated + failed + unfinished + held === 0) return;
  log.info('Moving user apps into plugins finished.', { migrated, failed, unfinished, held });
}

async function migrateApps(deps: AppsMigrationDeps, stopping: () => boolean): Promise<Outcomes> {
  const outcomes: Outcomes = { migrated: 0, failed: 0, unfinished: 0, held: 0, skipped: 0 };
  const paths = new AppPaths(deps.dataDir);
  const appIds = await legacyAppIds(paths);
  if (!appIds.length) return outcomes;
  const marker = await AppsMigrationMarker.read(deps.dataDir);
  const pending = appIds.filter((appId) => marker.entry(appId)?.state !== 'migrated');
  if (!pending.length) return outcomes;
  const [host, overlay] = await Promise.all([
    PluginHost.for(deps.dataDir, deps.log),
    AppOverlayStore.for(deps.dataDir, deps.log),
  ]);
  const ctx: AppMigrationContext = {
    host,
    overlay,
    consents: deps.consents,
    permissions: deps.permissions,
    paths,
    log: deps.log,
  };
  for (const appId of pending) {
    if (stopping()) break;
    const outcome = await migrateOne(ctx, marker, appId, deps.log).catch((error: unknown) => {
      // Only a marker write lands here; the entry left behind decides the next start.
      deps.log.warn('A user app could not be moved into a plugin.', {
        appId,
        error: errorMessage(error),
      });
      return 'failed' as const;
    });
    outcomes[outcome] += 1;
  }
  return outcomes;
}

/**
 * One app. An `in-progress` entry means an earlier pass never finished the app: it is undone first
 * (still `in-progress` while that does not finish), counting as that attempt's failure. Otherwise
 * an app with an overlay is a plugin already. A failed app is attempted again while
 * `retriesFailedApp` allows; each attempt writes `in-progress` before its first step and
 * `migrated` after its last, or undoes the app and writes `failed`.
 */
async function migrateOne(
  ctx: AppMigrationContext,
  marker: AppsMigrationMarker,
  appId: string,
  log: Logger,
): Promise<Outcome> {
  let entry = marker.entry(appId);
  if (entry?.state === 'in-progress') {
    const problem = await undoApp(ctx, appId);
    const error = entry.error ?? 'The service stopped before the app was moved.';
    entry = { ...entry, state: problem ? 'in-progress' : 'failed', error: problem ?? error };
    await marker.set(appId, entry);
    if (problem) {
      log.warn('An app moved in part is not undone yet; the next start tries again.', {
        appId,
        error: problem,
      });
      return 'unfinished';
    }
  } else if (ctx.overlay.find(appId)) return 'skipped';
  const record = await readLegacyApp(ctx.paths, appId).catch(() => null);
  if (!record) return 'skipped';
  if (entry?.state === 'failed' && !retriesFailedApp(entry, record.revision)) return 'held';
  const attempt = { attempts: (entry?.attempts ?? 0) + 1, appRevision: record.revision };
  await marker.set(appId, { state: 'in-progress', ...attempt });
  try {
    await migrateApp(ctx, record);
  } catch (cause) {
    const error = errorMessage(cause);
    const problem = await undoApp(ctx, appId);
    await marker.set(appId, {
      state: problem ? 'in-progress' : 'failed',
      ...attempt,
      error: problem ? `${error} ${problem}` : error,
    });
    log.warn('A user app could not be moved into a plugin and stays a legacy app.', {
      appId,
      error,
      ...(problem ? { undo: problem } : {}),
    });
    return problem ? 'unfinished' : 'failed';
  }
  await marker.set(appId, { state: 'migrated', ...attempt });
  return 'migrated';
}
