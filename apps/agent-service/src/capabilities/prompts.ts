import {
  PLUGIN_CONSENT_PRESENCE_TTL_MS,
  type CapabilityPluginConsumer,
} from '@atd/agent-contracts';
import type { CapabilityPrompts } from './authorize.js';

/**
 * Whether a consent prompt can be shown now (`CapabilityPrompts`), from the presence leases of the
 * windows that host the consent dialog. Only the settings window does today: while it is open and
 * visible it renews a lease (`PUT /v1/plugin-consents/presence/:clientId`) and drops it when it
 * hides or closes, and a lease nobody renews lapses after `PLUGIN_CONSENT_PRESENCE_TTL_MS`.
 *
 * The rule (design §3 "等待中的请求"): a plugin call that needs consent waits for the answer
 * only while a window that shows the dialog is live; otherwise it is refused at once and the
 * request waits in Atd behind a `consentNeeded` notice. A runtime consumer follows that rule
 * directly. A surface consumer would ask in its own window, but no surface window hosts the
 * dialog yet (plan T6), so it follows the same rule until one does; a lease never stands for a
 * window that could not show the request.
 */
export class ConsentPresence implements CapabilityPrompts {
  /** Client id to lease expiry (ms since the epoch). */
  private readonly leases = new Map<string, number>();

  constructor(private readonly now: () => number = Date.now) {}

  canAsk(_consumer: CapabilityPluginConsumer): boolean {
    const now = this.now();
    for (const [client, expires] of this.leases) {
      if (expires > now) return true;
      this.leases.delete(client);
    }
    return false;
  }

  /** Starts or renews a window's lease; answers how long it lasts. */
  enter(clientId: string): number {
    this.leases.set(clientId, this.now() + PLUGIN_CONSENT_PRESENCE_TTL_MS);
    return PLUGIN_CONSENT_PRESENCE_TTL_MS;
  }

  /** Ends a window's lease (it hid or closed); unknown ids are ignored. */
  leave(clientId: string): void {
    this.leases.delete(clientId);
  }
}
