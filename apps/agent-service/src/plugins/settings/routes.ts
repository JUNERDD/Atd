import type { FastifyInstance } from 'fastify';
import {
  parse,
  PluginIdSchema,
  PluginSettingsRequestSchema,
  type PluginDetail,
} from '@atd/agent-contracts';
import { Type } from 'typebox';
import type { Logger } from '../../logging.js';
import { RENDERER_ROUTE } from '../../relay-routes.js';
import { findInstalled } from '../detail.js';
import { followPluginChange } from '../follow-change.js';
import type { PluginHost } from '../host.js';
import { onPluginLifecycle } from '../lifecycle-events.js';
import { collectRenderedSkills } from '../rendered.js';
import { PluginSettingsStore, writePluginSettings } from './index.js';

export interface PluginSettingsRouteContext {
  dataDir: string;
  log: Logger;
  host: () => Promise<PluginHost>;
  detail: (id: string) => Promise<PluginDetail>;
}

const Params = Type.Object({ id: PluginIdSchema });

/**
 * `PUT /v1/plugins/:id/settings` (agent-contracts plugins.ts): stores schema settings the
 * service checked (settings/index.ts) and answers the plugin's detail. The running runtime gets
 * the new values through the `settings` push that follows the write (plugin-services.ts), and
 * the `/v1/plugins` mutation invalidates `extensions` (invalidate.ts). A removed plugin's
 * settings and keychain entries are deleted with it.
 */
export function registerPluginSettingsRoutes(
  app: FastifyInstance,
  ctx: PluginSettingsRouteContext,
): void {
  const store = () => PluginSettingsStore.for(ctx.dataDir, ctx.log);

  app.put('/v1/plugins/:id/settings', RENDERER_ROUTE, async (request) => {
    const { id } = parse(Params, request.params);
    const { values } = parse(PluginSettingsRequestSchema, request.body);
    const plugins = await ctx.host();
    const installed = findInstalled(await plugins.view(), id);
    await writePluginSettings(await store(), installed, values);
    await followPluginChange(ctx.dataDir);
    await collectRenderedSkills(plugins);
    return ctx.detail(id);
  });

  const stopForgetting = onPluginLifecycle(ctx.dataDir, async (event) => {
    if (event.type === 'removed') await (await store()).forget(event.pluginId);
  });
  app.addHook('onClose', async () => stopForgetting());
}
