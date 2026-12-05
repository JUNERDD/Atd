import type { FastifyInstance } from 'fastify';
import { Type } from 'typebox';
import {
  parse,
  PluginFileHandoffRequestSchema,
  PluginIdSchema,
  type PluginFileHandlerList,
} from '@atd/agent-contracts';
import type { Logger } from '../../logging.js';
import { RENDERER_ROUTE } from '../../relay-routes.js';
import type { ResourceStore } from '../../resources.js';
import { PluginHost } from '../host.js';
import { answeringRuntimeFailures } from '../runtime/http-failure.js';
import type { PluginDispatcher } from './dispatcher.js';
import { handOffFiles, listFileHandlers } from './file-handlers.js';

const HandoffParams = Type.Object({
  id: PluginIdSchema,
  trigger: Type.String({ minLength: 1, maxLength: 128 }),
});

/**
 * The `fileOpen` trigger routes (C26): the composer lists the effective file triggers to offer
 * "Send to <plugin>" on matching attachments, and hands the picked ones over. A hand-off answers
 * once the trigger function returned; its runtime failures answer as plugin-runtime errors.
 */
export function registerTriggerRoutes(
  app: FastifyInstance,
  deps: { dataDir: string; resources: ResourceStore; dispatcher: PluginDispatcher; log: Logger },
): void {
  const view = async () => (await PluginHost.for(deps.dataDir, deps.log)).view();

  app.get('/v1/plugin-file-handlers', RENDERER_ROUTE, async (): Promise<PluginFileHandlerList> => ({
    handlers: listFileHandlers(await view()),
  }));

  app.post('/v1/plugins/:id/triggers/:trigger/files', RENDERER_ROUTE, async (request, reply) => {
    const { id, trigger } = parse(HandoffParams, request.params);
    const { resourceIds } = parse(PluginFileHandoffRequestSchema, request.body);
    return answeringRuntimeFailures(reply, async () =>
      handOffFiles(deps, await view(), { pluginId: id, trigger, resourceIds }),
    );
  });
}
