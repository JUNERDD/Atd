import type { FastifyInstance } from 'fastify';
import { Type } from 'typebox';
import {
  McpServerIdSchema,
  parse,
  RuntimeIdSchema,
  type ApprovalPromptResponse,
} from '@atd/agent-contracts';
import { SHELL_ROUTE } from '../relay-routes.js';
import type { ConfirmRequest, ShellPresenter } from './shell-present.js';

/**
 * The routes `agent-service approve` calls to have the app confirm (agent-contracts
 * `shell-present.ts`): they show the native confirmation the page's `approval.request` shows and
 * answer the user's decision. They grant nothing themselves; the shell approves through the
 * existing approve routes. Without a shell they answer `shown: false` at once.
 */
export function registerApprovalPrompts(
  app: FastifyInstance,
  presenter: Pick<ShellPresenter, 'connected' | 'confirm'>,
): void {
  const prompt = async (request: ConfirmRequest): Promise<ApprovalPromptResponse> =>
    presenter.connected()
      ? { shown: true, result: await presenter.confirm(request) }
      : { shown: false };

  app.post('/v1/admin/approvals/mcp/:serverId/request', SHELL_ROUTE, async (request) => {
    const { serverId } = parse(Type.Object({ serverId: McpServerIdSchema }), request.params);
    return prompt({ kind: 'mcpServer', serverId });
  });
  app.post('/v1/admin/approvals/plugin-trust/:id/request', SHELL_ROUTE, async (request) => {
    const { id } = parse(Type.Object({ id: RuntimeIdSchema }), request.params);
    return prompt({ kind: 'pluginTrust', pluginId: id });
  });
}
