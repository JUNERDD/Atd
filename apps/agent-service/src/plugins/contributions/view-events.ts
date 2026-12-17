import {
  checkHostViewLimits,
  HostViewOutputSchema,
  type HostViewEventRequest,
  type HostViewEventResponse,
} from '@atd/agent-contracts';
import { Value } from 'typebox/value';
import { ConflictError } from '../../errors.js';
import { LedgerNotFound } from '../../ledger.js';
import { PluginHost } from '../host.js';
import { componentsOfKind } from '../kind-components.js';
import type { PluginRuntimes } from '../runtime/index.js';

/**
 * The host view round trip (T5.6, D19): an event from an open view goes to the plugin's view
 * handler (`views[name]` in its runtime), and its answer comes back checked against the host view
 * contract and limits, so the host never renders what it cannot bound. An answer that fails is
 * `invalid` with the reason the host words. Runtime failures reject with `RuntimeFailure`, which
 * the route answers as C26 maps it. Views are interactive, so their calls are not audited.
 */

/** How long one event may take; a view that loads longer shows its error with Retry. */
export const VIEW_EVENT_TIMEOUT_MS = 30_000;

/** The handler's answer as the route returns it. */
export function checkedAnswer(output: unknown): HostViewEventResponse {
  if (!Value.Check(HostViewOutputSchema, output)) {
    const issue = [...Value.Errors(HostViewOutputSchema, output)][0];
    const where = issue ? `${issue.instancePath || '/'} ${issue.message}` : 'it is not a view';
    return {
      kind: 'invalid',
      reason: 'invalid',
      message: `The view's answer: ${where}.`.slice(0, 1000),
    };
  }
  const failure = checkHostViewLimits(output);
  return failure === undefined ? output : { kind: 'invalid', ...failure };
}

/** Sends `request` to `pluginId`'s view `view`, which must be an enabled view of the plugin. */
export async function sendViewEvent(
  deps: { dataDir: string; runtimes: PluginRuntimes },
  target: { pluginId: string; view: string },
  request: HostViewEventRequest,
  signal: AbortSignal,
): Promise<HostViewEventResponse> {
  const host = await PluginHost.for(deps.dataDir);
  const catalog = await host.view();
  const found = componentsOfKind(catalog, 'view').find(
    ({ plugin, component }) => plugin.id === target.pluginId && component.name === target.view,
  );
  if (!found) throw new LedgerNotFound('View', target.view);
  if (!found.item.enabled) throw new ConflictError('This view is turned off. Turn it on first.');
  const { expectedRevision, ...event } = request;
  if (expectedRevision && expectedRevision !== found.plugin.revision)
    throw new ConflictError('The plugin was replaced. Open the current view again.');
  const lease = await deps.runtimes.acquire({
    pluginId: target.pluginId,
    ...(expectedRevision ? { revision: expectedRevision } : {}),
  });
  try {
    if (expectedRevision) {
      const current = componentsOfKind(await host.view(), 'view').some(
        ({ plugin, component, item }) =>
          plugin.id === target.pluginId &&
          plugin.revision === expectedRevision &&
          component.name === target.view &&
          item.enabled,
      );
      if (!current || lease.revision !== expectedRevision)
        throw new ConflictError('The approved view is no longer available.');
      signal.throwIfAborted();
    }
    const output = await lease.call({ kind: 'view', name: target.view }, event, {
      signal,
      timeoutMs: VIEW_EVENT_TIMEOUT_MS,
    });
    return checkedAnswer(output);
  } finally {
    lease.release();
  }
}

/** How long a plugin's view publications are followed after its views' last event. */
const FOLLOW_MS = 10 * 60_000;

/**
 * Follows the publications of plugins whose views were used lately: a `views.refresh(view)` the
 * runtime publishes reaches clients as one `pluginViews` invalidation per plugin, and the hosts
 * send their open views of it a `refresh` event. Following keeps a running runtime alive, so it
 * ends `FOLLOW_MS` after the plugin's last view event.
 */
export class ViewRefreshes {
  private readonly followed = new Map<string, { stop: () => void; timer: NodeJS.Timeout }>();

  constructor(
    private readonly runtimes: PluginRuntimes,
    private readonly announce: (pluginId: string) => void,
  ) {}

  follow(pluginId: string): void {
    const current = this.followed.get(pluginId);
    if (current) clearTimeout(current.timer);
    const stop =
      current?.stop ??
      this.runtimes.subscribe(pluginId, (publication) => {
        if (publication.kind === 'view') this.announce(pluginId);
      });
    const timer = setTimeout(() => this.end(pluginId), FOLLOW_MS);
    timer.unref();
    this.followed.set(pluginId, { stop, timer });
  }

  private end(pluginId: string): void {
    const current = this.followed.get(pluginId);
    if (!current) return;
    clearTimeout(current.timer);
    current.stop();
    this.followed.delete(pluginId);
  }

  // Deleting the entry being visited does not disturb a Map iteration.
  close(): void {
    for (const pluginId of this.followed.keys()) this.end(pluginId);
  }
}
