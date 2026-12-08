import { Type } from 'typebox';
import { Compile } from 'typebox/compile';
import { McpServerIdSchema, type McpAuthRequiredDetails } from '@atd/agent-contracts';

/**
 * Projects failed MCP proxy tool details (`proxy-tool.ts`) when a call stopped because the server
 * requires interactive OAuth sign-in (`auth_required`) or configuration (`needs_config`).
 */
const RawMcpAuthRequiredValidator = Compile(
  Type.Object({
    server: McpServerIdSchema,
    authRequired: Type.Union([Type.Literal('auth_required'), Type.Literal('needs_config')]),
    pluginId: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
    plugin: Type.Optional(Type.Object({ pluginId: Type.String({ minLength: 1, maxLength: 128 }) })),
  }),
);

export function projectMcpAuthRequiredDetails(raw: unknown): McpAuthRequiredDetails | undefined {
  if (!RawMcpAuthRequiredValidator.Check(raw)) return undefined;
  const colon = raw.server.indexOf(':');
  const derivedPluginId = colon > 0 ? raw.server.slice(0, colon) : undefined;
  const pluginId = raw.pluginId ?? raw.plugin?.pluginId ?? derivedPluginId;
  return {
    type: 'mcpAuthRequired',
    serverId: raw.server,
    reason: raw.authRequired,
    ...(pluginId ? { pluginId } : {}),
  };
}
