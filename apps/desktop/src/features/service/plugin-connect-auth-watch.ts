import { useEffect, useLayoutEffect, useRef } from 'react';
import { showErrorToast } from '../../components/toast-store';
import { serviceApi } from './extension-writes';
import { readMcpRow, type ConnectStep } from './plugin-connect-ops';

const AUTH_POLL_MS = 1_500;
const AUTH_TIMEOUT_MS = 5 * 60_000;
const SUCCESS_CLOSE_MS = 800;

/** Opens the full Settings › Extensions install review page for an L2–L4 or permissioned catalog plugin. */
export function openPluginInstallReview(pluginId: string): void {
  void window.desktop?.agent
    ?.openLink(`atd://plugins/${encodeURIComponent(pluginId)}`)
    .catch(showErrorToast);
}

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
