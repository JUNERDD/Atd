import type { FastifyInstance } from 'fastify';
import {
  Identifier,
  parse,
  PluginShortcutDecisionRequestSchema,
  type PluginShortcutListResponse,
} from '@atd/agent-contracts';
import { RENDERER_ROUTE } from '../relay-routes.js';
import {
  decidePluginShortcut,
  followPluginShortcutLifecycle,
  listPluginShortcutSuggestions,
} from './shortcut-suggestions.js';

/**
 * `/v1/plugin-shortcuts` (agent-contracts plugin-shortcuts.ts), beside `/v1/plugins` rather than
 * under it so no static segment competes with a plugin id. Also follows the plugin lifecycle for
 * as long as the server runs, so turning a plugin off or removing it gives its keys back.
 */
export function registerPluginShortcutRoutes(app: FastifyInstance, dataDir: string): void {
  const stopFollowing = followPluginShortcutLifecycle(dataDir);
  app.addHook('onClose', async () => stopFollowing());
  const list = async (): Promise<PluginShortcutListResponse> => ({
    suggestions: await listPluginShortcutSuggestions(dataDir),
  });

  app.get('/v1/plugin-shortcuts', RENDERER_ROUTE, list);
  app.post<{ Params: { commandId: string } }>(
    '/v1/plugin-shortcuts/:commandId',
    RENDERER_ROUTE,
    async (request) => {
      const commandId = parse(Identifier, request.params.commandId);
      const { decision } = parse(PluginShortcutDecisionRequestSchema, request.body);
      await decidePluginShortcut(dataDir, commandId, decision);
      return list();
    },
  );
}
