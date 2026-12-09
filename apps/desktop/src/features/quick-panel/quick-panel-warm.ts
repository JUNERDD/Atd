import type { PluginSummary } from '@atd/agent-contracts';
import { queryClient } from '../../lib/query-client';
import { onWindowVisible } from '../../window-state';
import { memoryQuery } from '../memory/use-memory-snapshot';
import {
  readAgents,
  readPlugins,
  readServiceStatus,
  serviceListKeys,
} from '../service/use-service';
import { applicationListQuery } from './use-application-list';
import { warmFileSearch } from './use-file-search';
import {
  isReferablePlugin,
  pluginCatalogQuietQuery,
  quietListKey,
  quietListQuery,
  readQuietMcp,
} from './use-service-lists';

/** Gap between background warm slices so IPC/service work never spikes together. */
const SLICE_GAP_MS = 80;

let warming = false;

function isWindowVisible(): boolean {
  return (
    document.documentElement.dataset.windowVisible !== 'false' &&
    document.visibilityState !== 'hidden'
  );
}

/** Runs `fn` after `delayMs` on an idle turn, with a plain timer fallback for WebKit. */
function runIdle(fn: () => void, delayMs = 0): void {
  const scheduleIdle = () => {
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(() => fn(), { timeout: 300 });
    } else {
      window.setTimeout(fn, 32);
    }
  };
  if (delayMs > 0) window.setTimeout(scheduleIdle, delayMs);
  else scheduleIdle();
}

/** Resolves once the panel window is visible, so hidden panels never burn CPU or IPC. */
function waitUntilVisible(): Promise<void> {
  if (isWindowVisible()) return Promise.resolve();
  return new Promise((resolve) => {
    const check = () => {
      if (!isWindowVisible()) return;
      unlisten();
      document.removeEventListener('visibilitychange', check);
      resolve();
    };
    const unlisten = onWindowVisible(check);
    document.addEventListener('visibilitychange', check);
  });
}

function nextIdleSlice(): Promise<void> {
  return new Promise((resolve) => runIdle(resolve, SLICE_GAP_MS));
}

async function runWarmSlices(): Promise<void> {
  await waitUntilVisible();

  // Slice 1: lightweight `@` service & memory lists (never touches the 280 KB marketplace catalog
  // or 59 KB slash skills list here).
  const slice1: Promise<unknown>[] = [];
  if (window.desktop?.service && window.desktop.agent) {
    slice1.push(queryClient.prefetchQuery(memoryQuery(true)).catch(() => undefined));
  }
  if (window.desktop?.service) {
    slice1.push(
      readServiceStatus()
        .then((status) => {
          if (status.state !== 'connected') return;
          return Promise.all([
            queryClient
              .prefetchQuery(quietListQuery(serviceListKeys.plugins, readPlugins, true))
              .catch(() => undefined),
            queryClient
              .prefetchQuery(quietListQuery(serviceListKeys.mcp, readQuietMcp, true))
              .catch(() => undefined),
            queryClient
              .prefetchQuery(quietListQuery(serviceListKeys.agents, readAgents, true))
              .catch(() => undefined),
          ]);
        })
        .catch(() => undefined),
    );
  }
  await Promise.all(slice1);

  // Slice 2: file index & native installed applications (staggered off the initial reveal/slice 1).
  await nextIdleSlice();
  await waitUntilVisible();
  if (window.desktop?.files) warmFileSearch();
  if (window.desktop?.computer) {
    await queryClient.prefetchQuery(applicationListQuery(true)).catch(() => undefined);
  }

  // Slice 3: only fetch marketplace catalog enrichment if at least one referable plugin is installed.
  const installed = queryClient.getQueryData<PluginSummary[]>(
    quietListKey(serviceListKeys.plugins),
  );
  if (!window.desktop?.service || !installed?.some(isReferablePlugin)) return;
  await nextIdleSlice();
  await waitUntilVisible();
  await queryClient.prefetchQuery(pluginCatalogQuietQuery(true)).catch(() => undefined);
}

/**
 * Quietly warms the `@` quick-panel caches in staggered idle slices after panel reveal so the very
 * first `@` opens with settled sections without spiking the Node service or Swift `@MainActor`.
 */
export function scheduleQuickPanelDataWarm(): void {
  if (warming) return;
  warming = true;
  void runWarmSlices().finally(() => {
    warming = false;
  });
}
