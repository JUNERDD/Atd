import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import type { MarketplaceCatalogEntry } from '@atd/agent-contracts';
import { serviceApi } from './extension-writes';
import type { PluginConnectRequest } from './plugin-connect-bus';
import { readMcpRow, type ConnectStep } from './plugin-connect-ops';
import { loadConnectSession, type LoadedConnectSession } from './plugin-connect-session';

const AUTH_POLL_MS = 1_500;
const AUTH_TIMEOUT_MS = 5 * 60_000;
const SUCCESS_CLOSE_MS = 800;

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

/** Runs success auto-close timing and live browser-OAuth watching for the connect dialog. */
export function useConnectStepWatchers(
  step: ConnectStep,
  serverId: string | null,
  callbacks: {
    onSuccessClose: () => void;
    onAuthReady: (target: 'success' | 'tenantSuccess') => void;
    onAuthRetry: () => void;
  },
): void {
  const callbacksRef = useRef(callbacks);
  useLayoutEffect(() => {
    callbacksRef.current = callbacks;
  });

  useEffect(() => {
    if (step !== 'success' && step !== 'tenantSuccess') return;
    const timer = window.setTimeout(() => callbacksRef.current.onSuccessClose(), SUCCESS_CLOSE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [step]);

  useEffect(() => {
    if ((step !== 'browser' && step !== 'tenantBrowser') || !serverId) return;
    const targetSuccess = step === 'tenantBrowser' ? 'tenantSuccess' : 'success';
    return watchBrowserAuth(serverId, {
      onReady: () => callbacksRef.current.onAuthReady(targetSuccess),
      onRetry: () => callbacksRef.current.onAuthRetry(),
    });
  }, [serverId, step]);
}

/** Loads the initial connect session once per open/retry, canceling cleanly on unmount. */
export function useConnectSessionLoader(params: {
  initializedRef: RefObject<boolean>;
  request: PluginConnectRequest;
  entry: MarketplaceCatalogEntry | null;
  catalogLoading: boolean;
  language: string;
  initTick: number;
  onLoaded: (loaded: LoadedConnectSession) => void;
  onError: () => void;
}): void {
  const { initializedRef, request, entry, catalogLoading, language, initTick } = params;
  const callbacksRef = useRef({ onLoaded: params.onLoaded, onError: params.onError });
  useLayoutEffect(() => {
    callbacksRef.current = { onLoaded: params.onLoaded, onError: params.onError };
  });

  useEffect(() => {
    if (initializedRef.current) return;
    if (!entry && catalogLoading && (request.mode ?? 'add') === 'add') return;
    initializedRef.current = true;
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
}
