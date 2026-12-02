import type { FastifyInstance } from 'fastify';
import { Type } from 'typebox';
import {
  parse,
  PluginDevelopmentRequestSchema,
  PluginIdSchema,
  type PluginDetail,
} from '@atd/agent-contracts';
import { ConflictError } from '../errors.js';
import type { Logger } from '../logging.js';
import { RENDERER_ROUTE } from '../relay-routes.js';
import { findInstalled, findPlugin, pluginDetail } from './detail.js';
import type { PluginDevelopmentMode } from './development.js';
import { isLocal, type LocalPlugin } from './development-state.js';
import { PluginHost } from './host.js';

const Params = Type.Object({ id: PluginIdSchema });

/**
 * Development mode routes (C27), both answering the plugin's detail: `PUT
 * /v1/plugins/:id/development {follow}` turns following its folder on or off, and `POST
 * /v1/plugins/:id/development/reinstall` reinstalls it now and answers once that settled, with a
 * failure in `development.failure`. Only a plugin installed from a local folder has a folder to
 * follow; any other is a conflict (409). Under `/v1/plugins`, both announce `extensions`.
 */
export function registerDevelopmentRoutes(
  app: FastifyInstance,
  mode: Pick<PluginDevelopmentMode, 'setFollow' | 'reinstall'>,
  deps: { dataDir: string; log: Logger },
): void {
  const local = async (id: string): Promise<{ host: PluginHost; plugin: LocalPlugin }> => {
    const host = await PluginHost.for(deps.dataDir, deps.log);
    const view = await host.view();
    findPlugin(view, id);
    const plugin = findInstalled(view, id);
    if (!isLocal(plugin))
      throw new ConflictError('Only a plugin installed from a local folder can follow its folder.');
    return { host, plugin };
  };
  const detail = async (host: PluginHost, id: string): Promise<PluginDetail> =>
    pluginDetail(host, await host.view(), id);

  app.put('/v1/plugins/:id/development', RENDERER_ROUTE, async (request) => {
    const { id } = parse(Params, request.params);
    const { follow } = parse(PluginDevelopmentRequestSchema, request.body);
    const { host, plugin } = await local(id);
    await mode.setFollow(plugin, follow);
    return detail(host, id);
  });

  app.post('/v1/plugins/:id/development/reinstall', RENDERER_ROUTE, async (request) => {
    const { id } = parse(Params, request.params);
    const { host } = await local(id);
    await mode.reinstall(id);
    return detail(host, id);
  });
}
