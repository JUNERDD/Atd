import { randomUUID } from 'node:crypto';
import {
  CAPABILITY_PENDING_TTL_MS,
  errorMessage,
  type CapabilityConsent,
  type CapabilityConsentDecision,
  type CapabilityModuleId,
  type CapabilityPendingRequest,
} from '@atd/agent-contracts';
import type { Logger } from '../logging.js';
import { ConsentLedger } from './consent-ledger.js';
import {
  callCancelled,
  capabilityDenied,
  capabilityGone,
  type CapabilityFailure,
} from './errors.js';

/** What a pending request is raised with; the store adds its id and times. */
export type ConsentDraft = Omit<CapabilityPendingRequest, 'id' | 'createdAt' | 'expiresAt'>;

/** One plugin's consent for one module, or for one subject (by key) inside it. */
export interface ConsentKey {
  pluginId: string;
  module: CapabilityModuleId;
  subject?: string | undefined;
}

/**
 * Consents that stopped granting: every consent of the plugin, of one module, or of one subject.
 * The broker ends the calls and subscriptions they authorized with `capability_gone`.
 */
export interface ConsentRevocation {
  pluginId: string;
  module?: CapabilityModuleId;
  subject?: string;
}

/** How a wait ends: the user's answer, the expiry, a newer request, the plugin's removal or a stop. */
type Outcome = CapabilityConsentDecision | 'expired' | 'replaced' | 'removed' | 'stopped';

type Keyed = Pick<CapabilityConsent, 'pluginId' | 'module' | 'subject'>;

const keyOf = (item: Keyed): ConsentKey => ({
  pluginId: item.pluginId,
  module: item.module,
  subject: item.subject?.key,
});

const sameKey = (item: Keyed, key: ConsentKey) =>
  item.pluginId === key.pluginId && item.module === key.module && item.subject?.key === key.subject;

const covers = (revocation: ConsentRevocation, item: Keyed) =>
  item.pluginId === revocation.pluginId &&
  (revocation.module === undefined || item.module === revocation.module) &&
  (revocation.subject === undefined || item.subject?.key === revocation.subject);

function failureFor(
  outcome: Exclude<Outcome, 'granted'>,
  request: ConsentDraft,
): CapabilityFailure {
  const what = `${request.pluginName} to use ${request.subject?.label ?? request.module}`;
  if (outcome === 'denied') return capabilityDenied(`The user did not allow ${what}.`);
  if (outcome === 'expired')
    return capabilityDenied(`Nobody answered the request for ${what} in time.`);
  if (outcome === 'replaced')
    return capabilityDenied(`The plugin changed while the request for ${what} waited.`);
  if (outcome === 'removed') return capabilityGone(`${request.pluginName} was removed.`);
  return callCancelled();
}

/**
 * Plugin consents and the requests waiting for one, persisted in the capability ledger. One
 * expiry rule covers every pending request (`CAPABILITY_PENDING_TTL_MS`), across restarts: a
 * request outlives the calls that raised it, so the user can still answer it from Atd, and a
 * later call joins it. The broker re-checks the stored consent after every wait, so whatever
 * decided it (a prompt, a plugin review, a settings switch), only the record authorizes.
 */
export class CapabilityConsents {
  private readonly waiters = new Map<string, Set<(outcome: Outcome) => void>>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly changedListeners = new Set<() => void>();
  private readonly revokedListeners = new Set<(revocation: ConsentRevocation) => void>();

  private constructor(
    private readonly ledger: ConsentLedger,
    private readonly log: Logger,
  ) {}

  /** Loads the ledger, drops requests that expired while the service was down, arms the rest. */
  static async load(dataDir: string, log: Logger): Promise<CapabilityConsents> {
    const store = new CapabilityConsents(await ConsentLedger.load(dataDir), log);
    const now = Date.now();
    if (store.ledger.data.pending.some((item) => Date.parse(item.expiresAt) <= now))
      await store.ledger.change((data) => {
        data.pending = data.pending.filter((item) => Date.parse(item.expiresAt) > now);
      });
    for (const request of store.ledger.data.pending) store.arm(request);
    return store;
  }

  find(key: ConsentKey): CapabilityConsent | undefined {
    return this.ledger.data.consents.find((item) => sameKey(item, key));
  }

  /** Stored consents, of one plugin when given. */
  consents(pluginId?: string): CapabilityConsent[] {
    return this.ledger.data.consents.filter((item) => !pluginId || item.pluginId === pluginId);
  }

  /** Waiting requests, oldest first, of one plugin when given. */
  pending(pluginId?: string): CapabilityPendingRequest[] {
    return this.ledger.data.pending
      .filter((item) => !pluginId || item.pluginId === pluginId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /**
   * The request for `draft`'s key: the one already waiting when it shows the same permissions
   * hash, else a new one. A request waiting for an older hash is replaced and its callers denied,
   * so a prompt never shows a scope the plugin no longer declares.
   */
  async raise(draft: ConsentDraft): Promise<CapabilityPendingRequest> {
    const key = keyOf(draft);
    const now = Date.now();
    const { request, replaced } = await this.ledger.change((data) => {
      const existing = data.pending.find((item) => sameKey(item, key));
      if (existing?.permissionsHash === draft.permissionsHash)
        return { request: existing, replaced: undefined };
      const created: CapabilityPendingRequest = {
        ...draft,
        id: randomUUID(),
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + CAPABILITY_PENDING_TTL_MS).toISOString(),
      };
      data.pending = [...data.pending.filter((item) => item !== existing), created];
      return { request: created, replaced: existing };
    });
    if (replaced) this.settle(replaced.id, 'replaced');
    if (!this.timers.has(request.id)) {
      this.arm(request);
      this.notifyChanged();
    }
    return request;
  }

  /**
   * Raises (or joins) the request for `draft` and waits for its answer. Resolves when it was
   * granted; otherwise fails `capability_denied`, `capability_gone` (plugin removed) or
   * `cancelled` (`signal`, service stop). The request itself stays until answered or expired.
   */
  async request(draft: ConsentDraft, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw callCancelled();
    const request = await this.raise(draft);
    const outcome = await new Promise<Outcome | 'aborted'>((resolve) => {
      const waiting = this.waiters.get(request.id) ?? new Set<(outcome: Outcome) => void>();
      this.waiters.set(request.id, waiting);
      const finish = (result: Outcome | 'aborted') => {
        waiting.delete(finish);
        signal?.removeEventListener('abort', onAbort);
        resolve(result);
      };
      const onAbort = () => finish('aborted');
      waiting.add(finish);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
    });
    if (outcome === 'granted') return;
    throw outcome === 'aborted' ? callCancelled() : failureFor(outcome, draft);
  }

  /** Answers a waiting request: stores the scope and hash it showed with `decision`. */
  async answer(requestId: string, decision: CapabilityConsentDecision): Promise<CapabilityConsent> {
    const consent = await this.ledger.change((data) => {
      const request = data.pending.find((item) => item.id === requestId);
      if (!request) throw capabilityGone('The consent request is no longer waiting.');
      data.pending = data.pending.filter((item) => item !== request);
      const record: CapabilityConsent = {
        pluginId: request.pluginId,
        module: request.module,
        ...(request.subject ? { subject: request.subject } : {}),
        decision,
        tier: request.tier,
        permissionsHash: request.permissionsHash,
        scope: request.scope,
        decidedAt: new Date().toISOString(),
      };
      data.consents = [...data.consents.filter((item) => !sameKey(item, keyOf(request))), record];
      return record;
    });
    this.settle(requestId, decision);
    this.notifyChanged();
    if (decision === 'denied') this.notifyRevoked(keyRevocation(consent));
    return consent;
  }

  /**
   * Stores a decision made outside a prompt (accepting a plugin review, a settings switch). A
   * request waiting for the same key is answered with it.
   */
  async decide(record: Omit<CapabilityConsent, 'decidedAt'>): Promise<void> {
    const key = keyOf(record);
    const settled = await this.ledger.change((data) => {
      const waiting = data.pending.filter((item) => sameKey(item, key));
      data.pending = data.pending.filter((item) => !sameKey(item, key));
      const stored: CapabilityConsent = { ...record, decidedAt: new Date().toISOString() };
      data.consents = [...data.consents.filter((item) => !sameKey(item, key)), stored];
      return waiting;
    });
    for (const request of settled) this.settle(request.id, record.decision);
    this.notifyChanged();
    if (record.decision === 'denied') this.notifyRevoked(keyRevocation(record));
  }

  /** Forgets the consents `revocation` names, so the next call asks again; their calls end. */
  async revoke(revocation: ConsentRevocation): Promise<void> {
    const removed = await this.ledger.change((data) => {
      const before = data.consents.length;
      data.consents = data.consents.filter((item) => !covers(revocation, item));
      return before - data.consents.length;
    });
    if (removed) this.notifyChanged();
    this.notifyRevoked(revocation);
  }

  /** Drops every consent and waiting request of a removed plugin; their calls end. */
  async forget(pluginId: string): Promise<void> {
    const dropped = await this.ledger.change((data) => {
      const waiting = data.pending.filter((item) => item.pluginId === pluginId);
      data.pending = data.pending.filter((item) => item.pluginId !== pluginId);
      data.consents = data.consents.filter((item) => item.pluginId !== pluginId);
      return waiting;
    });
    for (const request of dropped) this.settle(request.id, 'removed');
    this.notifyChanged();
    this.notifyRevoked({ pluginId });
  }

  /** Runs `listener` after consents or waiting requests changed (clients refresh their prompts). */
  onChanged(listener: () => void): () => void {
    this.changedListeners.add(listener);
    return () => {
      this.changedListeners.delete(listener);
    };
  }

  /** Runs `listener` when consents stop granting. */
  onRevoked(listener: (revocation: ConsentRevocation) => void): () => void {
    this.revokedListeners.add(listener);
    return () => {
      this.revokedListeners.delete(listener);
    };
  }

  /** Ends every wait (service stop); waiting requests stay in the ledger for the next start. */
  dispose(): void {
    for (const id of this.waiters.keys()) this.settle(id, 'stopped');
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  private arm(request: CapabilityPendingRequest): void {
    if (this.timers.has(request.id)) return;
    const timer = setTimeout(
      () => void this.expire(request.id),
      Math.max(0, Date.parse(request.expiresAt) - Date.now()),
    );
    timer.unref();
    this.timers.set(request.id, timer);
  }

  private async expire(requestId: string): Promise<void> {
    try {
      await this.ledger.change((data) => {
        data.pending = data.pending.filter((item) => item.id !== requestId);
      });
    } catch (error) {
      this.log.warn('An expired capability request could not be removed.', {
        error: errorMessage(error),
      });
    }
    this.settle(requestId, 'expired');
    this.notifyChanged();
  }

  private settle(requestId: string, outcome: Outcome): void {
    const timer = this.timers.get(requestId);
    if (timer) clearTimeout(timer);
    this.timers.delete(requestId);
    const waiting = this.waiters.get(requestId);
    this.waiters.delete(requestId);
    // Each waiter removes itself; a Set iteration tolerates deleting the current entry.
    for (const waiter of waiting ?? []) waiter(outcome);
  }

  private notifyChanged(): void {
    for (const listener of this.changedListeners) this.guard(() => listener());
  }

  private notifyRevoked(revocation: ConsentRevocation): void {
    for (const listener of this.revokedListeners) this.guard(() => listener(revocation));
  }

  /** A broken listener must not undo a change that already landed. */
  private guard(run: () => void): void {
    try {
      run();
    } catch (error) {
      this.log.warn('A capability consent listener failed.', { error: errorMessage(error) });
    }
  }
}

function keyRevocation(item: Keyed): ConsentRevocation {
  return {
    pluginId: item.pluginId,
    module: item.module,
    ...(item.subject ? { subject: item.subject.key } : {}),
  };
}
