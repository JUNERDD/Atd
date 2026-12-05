import { rm } from 'node:fs/promises';
import { APP_SUMMARY_MAX_LENGTH, type AppVersion } from '@atd/agent-contracts';
import { appNotFound } from './errors.js';
import type { AppPaths } from './paths.js';
import type { Built, PublishRequest, RecordedBuild } from './publish.js';
import { runtimeWindow, type AppRecord } from './records.js';
import type { AppStore } from './store.js';
import { installVersion, runVersion } from './versions.js';

/**
 * Publishes a build of an app that has not migrated yet, as before plugins (C38 §8: it stays a
 * legacy app until the next start's migration moves it): the draft assembled in its versions
 * directory becomes its next build revision inside the store change that records it, in place of
 * the current version when this run published that one (`runVersion`), otherwise as the next
 * version. Only existing apps come here; a new app is a plugin from its first build.
 */
export async function recordLegacyBuild(
  deps: { paths: AppPaths; store: AppStore },
  request: PublishRequest,
  existing: AppRecord,
  built: Built,
): Promise<RecordedBuild> {
  const { manifest } = built;
  const appId = existing.id;
  let version: AppVersion | undefined;
  let updated = false;
  try {
    const app = await deps.store.change(appId, async (draft) => {
      if (!draft) throw appNotFound(appId);
      const replace = await runVersion(deps.paths, appId, draft.currentVersion, request.runId);
      version = await installVersion(
        deps.paths,
        appId,
        built.draft,
        {
          ...(request.runId ? { runId: request.runId } : {}),
          summary: request.summary.slice(0, APP_SUMMARY_MAX_LENGTH),
          typecheck: built.typecheck,
        },
        { current: { version: draft.currentVersion, revision: draft.revision }, replace },
      );
      updated = replace !== null;
      const { purposes: _purposes, accentColor: _accentColor, ...kept } = draft;
      return {
        ...kept,
        name: manifest.name,
        description: manifest.description,
        ...(manifest.accentColor ? { accentColor: manifest.accentColor } : {}),
        currentVersion: version.n,
        revision: version.revision,
        window: runtimeWindow(manifest),
        capabilities: manifest.capabilities,
        ...(manifest.purposes ? { purposes: manifest.purposes } : {}),
        // The last reported declarations stay until this build's backend reports its own, so the
        // widget catalog keeps the app through a rebuild; a build without a backend never reports.
        widgets: built.hasServer ? draft.widgets : [],
        widgetsRevision: built.hasServer ? draft.widgetsRevision : null,
        updatedAt: new Date().toISOString(),
      };
    });
    if (!version) throw new Error('The version was not recorded.');
    return { app: { id: app.id, name: app.name }, version, updated };
  } finally {
    // A published draft was renamed into place; one still here belongs to a failed publish.
    await rm(built.draft, { recursive: true, force: true });
  }
}
