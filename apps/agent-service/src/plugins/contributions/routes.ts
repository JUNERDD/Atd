import type { FastifyInstance } from 'fastify';
import {
  HostViewEventRequestSchema,
  parse,
  PluginIdSchema,
  UiContributionsQuerySchema,
  type HostViewEventResponse,
  type UiContributionsResponse,
} from '@atd/agent-contracts';
import { ItemNameSchema } from '@atd/plugin-kit';
import { CommandStore } from '../../commands/store.js';
import { invalidateOffRoute } from '../../invalidate.js';
import type { Logger } from '../../logging.js';
import { RENDERER_ROUTE } from '../../relay-routes.js';
import { TrailingFlush } from '../../trailing-flush.js';
import { onPluginLifecycle } from '../lifecycle-events.js';
import { answeringRuntimeFailures } from '../runtime/http-failure.js';
import type { PluginRuntimes } from '../runtime/index.js';
import { uiContributions } from './resolve.js';
import { sendViewEvent, ViewRefreshes } from './view-events.js';

export interface ContributionRoutesDeps {
  dataDir: string;
  log: Logger;
  runtimes: PluginRuntimes;
}

/** Bursts of plugin and command changes reach clients as one pair of frames per window. */
const ANNOUNCE_WINDOW_MS = 250;

/** Settings fields that change what `/v1/ui/contributions` serves. */
const CONTRIBUTION_SETTINGS = ['layout', 'language'];

/**
 * The UI contribution routes for the renderer (T5.3, T5.6): the merged slot entries and the host
 * view event round trip. What the entries and the status items are made of changes with plugins
 * (any lifecycle event), commands (every command store change, plugin command switches included)
 * and the `layout` and `language` settings, so those announce `contributions` (and, for plugins
 * and commands, `statusItems`); plugin route writes are announced by invalidate.ts.
 */
export function serveContributions(app: FastifyInstance, deps: ContributionRoutesDeps): void {
  const changed = new TrailingFlush(() => {
    invalidateOffRoute(app, { type: 'invalidate', scope: 'contributions' });
    invalidateOffRoute(app, { type: 'invalidate', scope: 'statusItems' });
  }, ANNOUNCE_WINDOW_MS);
  const refreshes = new ViewRefreshes(deps.runtimes, (pluginId) =>
    invalidateOffRoute(app, { type: 'invalidate', scope: 'pluginViews', pluginId }),
  );

  app.get(
    '/v1/ui/contributions',
    RENDERER_ROUTE,
    async (request): Promise<UiContributionsResponse> => {
      const { lang } = parse(UiContributionsQuerySchema, request.query);
      return uiContributions(deps.dataDir, deps.log, lang);
    },
  );

  app.post<{ Params: { id: string; view: string } }>(
    '/v1/plugins/:id/views/:view/events',
    RENDERER_ROUTE,
    async (request, reply) => {
      const pluginId = parse(PluginIdSchema, request.params.id);
      const view = parse(ItemNameSchema, request.params.view);
      const body = parse(HostViewEventRequestSchema, request.body);
      refreshes.follow(pluginId);
      // A client that went away (the view closed) cancels the plugin's call.
      const controller = new AbortController();
      reply.raw.once('close', () => {
        if (!reply.raw.writableFinished) controller.abort();
      });
      return answeringRuntimeFailures(reply, (): Promise<HostViewEventResponse> =>
        sendViewEvent(deps, { pluginId, view }, body, controller.signal),
      );
    },
  );

  const stopLifecycle = onPluginLifecycle(deps.dataDir, () => changed.schedule());
  const stopCommands = CommandStore.onChanged(deps.dataDir, () => changed.schedule());
  app.addHook('onResponse', async (request, reply) => {
    if (request.method !== 'PATCH' || reply.statusCode >= 400) return;
    if (request.routeOptions.url !== '/v1/settings') return;
    const { body } = request;
    if (typeof body !== 'object' || body === null) return;
    if (CONTRIBUTION_SETTINGS.some((field) => field in body))
      invalidateOffRoute(app, { type: 'invalidate', scope: 'contributions' });
  });
  app.addHook('onClose', async () => {
    stopLifecycle();
    stopCommands();
    changed.cancel();
    refreshes.close();
  });
}
