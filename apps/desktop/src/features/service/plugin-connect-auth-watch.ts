import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { MarketplaceCatalogEntry, PluginInstallPreview } from '@atd/agent-contracts';
import { serviceApi } from './extension-writes';
import { readMcpRow, type ConnectStep, type PluginConnectTarget } from './plugin-connect-ops';
import { loadConnectSession, type LoadedConnectSession } from './plugin-connect-session';
import { evictCatalogPreview, fetchCatalogPreview } from './plugin-preview-cache';

const AUTH_POLL_MS = 1_500;
const AUTH_TIMEOUT_MS = 5 * 60_000;

/**
 * Watches a server waiting on browser OAuth via `extensions` events and periodic status checks.
 * When `signedIn()` moves the server from `auth_required` to `disconnected`, connects once so the
 * server reaches `ready` before invoking `onReady`.
 */
export function watchBrowserAuth(
  serverId: string,
  callbacks: { onReady: () => void; onRetry: () => void },
): () => void {
  let active = true;
  let connecting = false;
  const check = async () => {
    try {
      const row = await readMcpRow(serverId);
      if (!active || !row) return;
      if (row.state === 'ready') {
        active = false;
        callbacks.onReady();
        return;
      }
      if (row.state === 'disconnected' && !connecting) {
        connecting = true;
        try {
          await serviceApi().mcpConnect(serverId);
          if (active) {
            active = false;
            callbacks.onReady();
          }
        } catch {
          if (active) {
            active = false;
            callbacks.onRetry();
          }
        }
        return;
      }
      if (row.state === 'error' || (row.state === 'auth_required' && row.lastError.trim())) {
        active = false;
        callbacks.onRetry();
      }
    } catch {
      // Keep waiting across transient read failures until timeout or user retry.
    }
  };
  const unsubscribe = window.desktop?.service?.onChange((event) => {
    if (event.type === 'extensions') void check();
  });
  const poll = window.setInterval(() => void check(), AUTH_POLL_MS);
  const timeout = window.setTimeout(() => {
    if (!active) return;
    active = false;
    callbacks.onRetry();
  }, AUTH_TIMEOUT_MS);
  void check();
  return () => {
    active = false;
    unsubscribe?.();
    window.clearInterval(poll);
    window.clearTimeout(timeout);
  };
}

/** Runs live browser-OAuth watching for the in-page plugin connect card. */
export function useConnectStepWatchers(
  step: ConnectStep,
  serverId: string | null,
  callbacks: {
    onAuthReady: (target: 'success' | 'tenantSuccess') => void;
    onAuthRetry: () => void;
  },
): void {
  const callbacksRef = useRef(callbacks);
  useLayoutEffect(() => {
    callbacksRef.current = callbacks;
  });

  useEffect(() => {
    if ((step !== 'browser' && step !== 'tenantBrowser') || !serverId) return;
    const targetSuccess = step === 'tenantBrowser' ? 'tenantSuccess' : 'success';
    return watchBrowserAuth(serverId, {
      onReady: () => callbacksRef.current.onAuthReady(targetSuccess),
      onRetry: () => callbacksRef.current.onAuthRetry(),
    });
  }, [serverId, step]);
}

/**
 * Loads the initial connect session once per mount/retry and passively warms catalog previews in
 * the background for uninstalled L1 `instant`/`oauth` plugins without blocking Frame-0 CTAs.
 * Returns `true` while a passive catalog preview fetch is in flight.
 */
export function useConnectSessionLoader(params: {
  initializedRef: RefObject<boolean>;
  request: PluginConnectTarget;
  entry: MarketplaceCatalogEntry | null;
  catalogLoading: boolean;
  installed: boolean;
  hasPreview: boolean;
  language: string;
  initTick: number;
  onLoaded: (loaded: LoadedConnectSession) => void;
  onPreview: (preview: PluginInstallPreview) => void;
  onError: () => void;
}): boolean {
  const {
    initializedRef,
    request,
    entry,
    catalogLoading,
    installed,
    hasPreview,
    language,
    initTick,
  } = params;
  const callbacksRef = useRef({
    onLoaded: params.onLoaded,
    onPreview: params.onPreview,
    onError: params.onError,
  });
  useLayoutEffect(() => {
    callbacksRef.current = {
      onLoaded: params.onLoaded,
      onPreview: params.onPreview,
      onError: params.onError,
    };
  });

  useEffect(() => {
    if (initializedRef.current) return;
    if (!entry && catalogLoading && (request.mode ?? 'add') === 'add') return;
    initializedRef.current = true;
    if (initTick > 0) evictCatalogPreview(request.pluginId);
    let active = true;
    let settled = false;
    void loadConnectSession(request, entry, language).then(
      (loaded) => {
        settled = true;
        if (active) callbacksRef.current.onLoaded(loaded);
      },
      () => {
        settled = true;
        if (active) callbacksRef.current.onError();
      },
    );
    return () => {
      active = false;
      if (!settled) initializedRef.current = false;
    };
  }, [catalogLoading, entry, initTick, initializedRef, language, request]);

  const shouldPassivePreview =
    !installed &&
    !hasPreview &&
    (request.mode ?? 'add') === 'add' &&
    entry !== null &&
    !entry.installed &&
    entry.layer <= 1 &&
    (entry.setupKind === 'instant' || entry.setupKind === 'oauth');
  const passiveKey = shouldPassivePreview && entry ? `${request.pluginId}:${initTick}` : null;
  const [settledKey, setSettledKey] = useState<string | null>(null);

  useEffect(() => {
    if (!passiveKey || !entry) return;
    let active = true;
    void fetchCatalogPreview(request.pluginId, entry).then(
      (preview) => {
        if (!active) return;
        setSettledKey(passiveKey);
        callbacksRef.current.onPreview(preview);
      },
      () => {
        if (active) setSettledKey(passiveKey);
      },
    );
    return () => {
      active = false;
    };
  }, [entry, passiveKey, request.pluginId]);

  return passiveKey !== null && settledKey !== passiveKey;
}
