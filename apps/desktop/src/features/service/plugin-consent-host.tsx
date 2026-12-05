import { useEffect, useState, useSyncExternalStore } from 'react';
import { PLUGIN_CONSENT_PRESENCE_RENEW_MS } from '@atd/agent-contracts';
import { PluginConsentDialog } from './plugin-consent-dialog';
import {
  askConsent,
  closeConsent,
  consentShownAt,
  useConsentAsk,
  wasClosed,
} from './plugin-consent-store';
import { usePendingConsents } from './use-plugin-consents';
import { useServiceStatus } from './use-service';

function subscribeVisibility(listener: () => void) {
  document.addEventListener('visibilitychange', listener);
  return () => document.removeEventListener('visibilitychange', listener);
}
const isVisible = () => document.visibilityState === 'visible';

/**
 * Holds this window's presence lease while it is shown (`PUT /v1/plugin-consents/presence`): while
 * a lease lives, a plugin call that needs a consent waits for the dialog here instead of failing
 * with a plugin notice. The lease ends when the window hides or its page goes away, and expires on
 * its own if the page dies without saying so.
 */
function usePresenceLease(active: boolean) {
  const [clientId] = useState(() => crypto.randomUUID());
  useEffect(() => {
    const bridge = window.desktop?.service;
    if (!active || !bridge) return;
    const renew = () => void bridge.setConsentPresence(clientId, true).catch(() => undefined);
    const leave = () => void bridge.setConsentPresence(clientId, false).catch(() => undefined);
    renew();
    const timer = window.setInterval(renew, PLUGIN_CONSENT_PRESENCE_RENEW_MS);
    window.addEventListener('pagehide', leave);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('pagehide', leave);
      leave();
    };
  }, [active, clientId]);
}

/**
 * The settings window's consent host (plan T0.10): it holds the presence lease while the window
 * is shown, opens the dialog for the oldest plugin call waiting for an answer, closes it when that
 * request stops waiting (answered elsewhere, expired, revoked), and renders the one consent
 * dialog the plugin switches and plugin pages ask through.
 */
export function PluginConsentHost() {
  const connected = useServiceStatus().status?.state === 'connected';
  const visible = useSyncExternalStore(subscribeVisibility, isVisible);
  usePresenceLease(connected && visible);
  const pending = usePendingConsents(connected);
  const ask = useConsentAsk();
  useEffect(() => {
    if (!pending) return;
    const { requests, readAt } = pending;
    if (ask?.kind === 'pending') {
      const waiting = requests.some((request) => request.id === ask.request.id);
      if (!waiting && readAt >= consentShownAt()) closeConsent(ask, false);
      return;
    }
    if (ask || !visible) return;
    const next = requests.find((request) => !wasClosed(request.id));
    if (next) askConsent({ kind: 'pending', request: next });
  }, [ask, pending, visible]);
  return <PluginConsentDialog />;
}
