import { APP_SUMMARY_MAX_LENGTH, errorMessage } from '@atd/agent-contracts';
import type { PluginHost } from '../plugins/host.js';
import { PluginDataStores } from '../plugins/surfaces/data-stores.js';
import { currentVersionOf } from './directory.js';
import { appNotFound, buildFailed } from './errors.js';
import { appPluginManifest, buildNetwork } from './plugin/manifest.js';
import type { AppOverlay, AppOverlayVersion } from './plugin/overlay-records.js';
import type { AppOverlayStore } from './plugin/overlay-store.js';
import { AppRevisionTooLargeError, publishAppRevision } from './plugin/revision.js';
import {
  acceptAppRevision,
  nextBuild,
  nextVersionNumber,
  toAppVersion,
} from './plugin-versions.js';
import type { Built, PublishRequest, RecordedBuild } from './publish.js';
import { newAppId } from './store.js';

export interface PluginPublishDeps {
  overlay: AppOverlayStore;
  host(): Promise<PluginHost>;
}

/**
 * Publishes a build of a migrated app, or the first build of a new app, as a revision of the
 * app's `agent` plugin (C38 §3, C39) inside the overlay change that records it: in place of the
 * current version when this run published that one, its number kept, otherwise as the next
 * version. The generated `plugin.json` declares exactly the hosts the manifest names (U9), and the
 * revision is reviewed and its plugin turned on at once, since the user approved the build (U8).
 * A new app takes its id and its pages' data store before anything else names it. A build over
 * the plugin bundle limits fails like any build; a new app whose record never landed after its
 * plugin was published loses that plugin again.
 */
export async function recordPluginBuild(
  deps: PluginPublishDeps,
  request: PublishRequest,
  existing: AppOverlay | undefined,
  built: Built,
): Promise<RecordedBuild> {
  const { manifest } = built;
  const host = await deps.host();
  const appId = existing?.id ?? newAppId();
  if (!existing) await PluginDataStores.for(host.dataDir).id(appId);
  let published = false;
  let updated = false;
  try {
    const app = await deps.overlay.change(appId, async (draft) => {
      if (!draft && existing) throw appNotFound(appId);
      if (draft && !existing) throw new Error(`The new app id ${appId} is taken.`);
      const current = draft && currentVersionOf(draft);
      const replace = request.runId && current?.runId === request.runId ? current : null;
      const n = replace?.n ?? (draft ? nextVersionNumber(draft) : 1);
      const sourceTaskId = draft?.sourceTaskId ?? request.taskId;
      const plugin = appPluginManifest({
        appId,
        version: n,
        manifest,
        hasServer: built.hasServer,
        network: buildNetwork(manifest),
      });
      const reviewed = await publishAppRevision(host, {
        build: built.draft,
        manifest: plugin,
        taskId: sourceTaskId,
      }).catch((error: unknown) => {
        if (error instanceof AppRevisionTooLargeError) throw buildFailed(error.message);
        throw error;
      });
      published = true;
      await acceptAppRevision(host, appId, reviewed);
      const now = new Date().toISOString();
      const build = draft ? nextBuild(draft) : 1;
      const written = {
        revision: reviewed.revision,
        build,
        updatedAt: now,
        ...(request.runId ? { runId: request.runId } : {}),
        summary: request.summary.slice(0, APP_SUMMARY_MAX_LENGTH),
        typecheck: built.typecheck,
      };
      const version: AppOverlayVersion = replace
        ? { ...replace, ...written }
        : { n, createdAt: now, ...written };
      updated = replace !== null;
      return {
        id: appId,
        name: manifest.name,
        description: manifest.description,
        ...(manifest.accentColor ? { accentColor: manifest.accentColor } : {}),
        sourceTaskId,
        currentVersion: n,
        versions: [version, ...(draft?.versions ?? []).filter((kept) => kept.n !== n)],
        ...(manifest.purposes ? { purposes: manifest.purposes } : {}),
        // As for a legacy app: the last reported declarations stay until this build reports.
        widgets: built.hasServer ? (draft?.widgets ?? []) : [],
        widgetsRevision: built.hasServer ? (draft?.widgetsRevision ?? null) : null,
        revision: build,
        createdAt: draft?.createdAt ?? now,
        updatedAt: now,
      };
    });
    const version = toAppVersion(currentVersionOf(app));
    return { app: { id: app.id, name: app.name }, version, updated };
  } catch (error) {
    if (!existing && published) await removeOrphan(host, appId, error);
    throw error;
  }
}

/** Uninstalls a new app's plugin whose overlay was never written, so no app-less plugin stays. */
async function removeOrphan(host: PluginHost, appId: string, cause: unknown): Promise<void> {
  const failure = await host.uninstall(appId).then(
    () => null,
    (error: unknown) => error,
  );
  if (failure)
    throw new Error(
      `${errorMessage(cause)} Its plugin ${appId} could not be removed either: ${errorMessage(failure)}`,
      { cause },
    );
}
