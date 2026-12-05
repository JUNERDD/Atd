import type { RuntimeReporter } from '../../plugins/runtime/index.js';
import type { PluginAppBackendDeps } from './runtime-backends.js';
import type { AppOverlay } from './overlay-records.js';
import { backendLogSink, crashMessage, diagnoseBackend } from './runtime-logs.js';

/** The app version and build a plugin revision runs, as the overlay records them. */
interface RevisionBuild {
  version: number;
  build: number;
}

/**
 * The version and build of `revision`: the current version's build revision when it runs the
 * current files, else the kept version that names it (a revert republishes earlier files as the
 * same revision under a new build). Null when no kept version names it any more.
 */
function buildOf(app: AppOverlay | undefined, revision: string): RevisionBuild | null {
  if (!app) return null;
  const current = app.versions.find((version) => version.n === app.currentVersion);
  if (current?.revision === revision) return { version: current.n, build: app.revision };
  const kept = app.versions.find((version) => version.revision === revision);
  return kept ? { version: kept.n, build: kept.build } : null;
}

/**
 * What the processes of an app's backend report, routed as the legacy backends route it
 * (backend-manager.ts): what a ready backend registered goes to the widget publisher with the
 * build it runs, output to the service's debug log, warnings and errors to the app's diagnostics
 * in batches, widget reloads to the publisher, and a crash or a stop against its will to the
 * diagnostics with the end of its stderr.
 */
export function appBackendReporter(deps: PluginAppBackendDeps, appId: string): RuntimeReporter {
  const sinks = new Map<string, ReturnType<typeof backendLogSink>>();
  const versionOf = (revision: string) =>
    buildOf(deps.overlay.find(appId), revision)?.version ?? null;
  const sinkOf = (revision: string) => {
    let sink = sinks.get(revision);
    if (!sink) {
      sink = backendLogSink(deps.diagnostics, appId, versionOf(revision));
      sinks.set(revision, sink);
    }
    return sink;
  };
  return {
    ready(revision, registry) {
      const build = buildOf(deps.overlay.find(appId), revision);
      if (build)
        deps.widgetsReady(appId, build.build, { api: registry.api, widgets: registry.widgets });
    },
    log(revision, level, message) {
      if (level === 'info') return deps.log.debug('App backend output.', { appId, message });
      sinkOf(revision)(level, message);
    },
    widgetReload: (_revision, widgetId) => deps.widgetReload(appId, widgetId),
    ended(revision, failure, exit) {
      sinks.delete(revision);
      const version = versionOf(revision);
      if (!exit.expected)
        void diagnoseBackend(deps.diagnostics, appId, version, crashMessage(exit), exit.stderr);
      else if (failure) void diagnoseBackend(deps.diagnostics, appId, version, failure.message);
    },
  };
}
