import type { AgentPermissionsWire, BuiltinStatusWire } from '@atd/agent-client';
import {
  McpAuthDraftSchema,
  McpServerExposureSchema,
  McpServerIdSchema,
  SkillName,
  SubagentNameSchema,
  SubagentPermissionsSchema,
  type DevelopmentSyncResponse,
  type McpServerToolsResponse,
  type PluginOpenContext,
  type PluginOpenTarget,
  type ServiceUnavailableCode,
  type SubagentPermissions,
} from '@atd/agent-contracts';
import { Type, type Static } from 'typebox';
import { McpApprovalRequestSchema, type ServiceMcpApprovalBridge } from './mcp-approval-requests';
import {
  PluginConsentRequestSchema,
  type ServicePluginConsentBridge,
} from './plugin-consent-requests';
import {
  PluginFileHandlerRequestSchema,
  type ServicePluginFileHandlerBridge,
} from './plugin-file-handlers';
import {
  PluginContributionRequestSchema,
  type ServicePluginContributionBridge,
} from './plugin-contribution-requests';
import { PluginRequestSchema, type ServicePluginBridge } from './plugin-requests';
import {
  PluginRuntimeRequestSchema,
  type ServicePluginRuntimeBridge,
} from './plugin-runtime-requests';
import {
  PluginSurfaceRequestSchema,
  type ServicePluginSurfaceBridge,
} from './plugin-surface-requests';

export const ServiceStateSchema = Type.Union([
  Type.Literal('disconnected'),
  Type.Literal('connecting'),
  Type.Literal('connected'),
  Type.Literal('reconnecting'),
]);
export type ServiceState = Static<typeof ServiceStateSchema>;

/** Connection + liveness mirrored from /v1/status; no token ever crosses IPC. */
export interface ServiceStatusView {
  state: ServiceState;
  detail: string;
  failureCode?: ServiceUnavailableCode | null;
  serviceId: string | null;
  epoch: number | null;
  draining: boolean;
  activeRuns: number;
  pendingConfirms: number;
  pendingCapabilities: number;
  dataDir: string | null;
  baseUrl: string | null;
  stream: { epoch: number; seq: number };
}

const RoleToolSchema = Type.Union([
  Type.Literal('read'),
  Type.Literal('write'),
  Type.Literal('edit'),
  Type.Literal('bash'),
  Type.Literal('command'),
]);

const RoleIdSchema = Type.String({
  minLength: 1,
  maxLength: 128,
  pattern: '^[A-Za-z0-9][A-Za-z0-9_-]*$',
});

/** A Personal item's name (it also names the file), never qualified by a plugin. */
const PersonalItemNameSchema = Type.String({
  minLength: 1,
  maxLength: 128,
  pattern: '^[A-Za-z0-9][A-Za-z0-9_-]*$',
});

/** Built-in resource id (`skill:<name>` or `role:<id>`), checked before it reaches the service URL. */
const BuiltinIdSchema = Type.String({
  minLength: 1,
  maxLength: 134,
  pattern: '^(skill|role):[A-Za-z0-9][A-Za-z0-9_-]{0,127}$',
});

/**
 * What the MCP form saves (`McpServerUpsertRequest` plus the server id). Auth is the contract's
 * draft, OAuth client included; `exposure` and `exposeResources` replace the stored ones when sent.
 * The page never sends env or header values, so the service keeps the stored ones.
 */
const McpUpsertFieldsSchema = Type.Object({
  serverId: Type.String({
    minLength: 1,
    maxLength: 128,
    pattern: '^[a-zA-Z0-9_-]+$',
  }),
  transport: Type.Union([
    Type.Literal('stdio'),
    Type.Literal('streamable-http'),
    Type.Literal('sse'),
  ]),
  command: Type.Optional(Type.String({ maxLength: 1024 })),
  args: Type.Optional(Type.Array(Type.String({ maxLength: 4096 }), { maxItems: 100 })),
  url: Type.Optional(Type.String({ maxLength: 2048 })),
  auth: McpAuthDraftSchema,
  exposure: Type.Optional(McpServerExposureSchema),
  exposeResources: Type.Optional(Type.Boolean()),
});
export type McpUpsertInput = Static<typeof McpUpsertFieldsSchema>;

export const ServiceRequestSchema = Type.Union([
  Type.Object({ action: Type.Literal('syncDevelopment') }),
  Type.Object({ action: Type.Literal('status') }),
  Type.Object({
    action: Type.Literal('connect'),
    dataDir: Type.String({ minLength: 1, maxLength: 2048 }),
  }),
  Type.Object({ action: Type.Literal('disconnect') }),
  Type.Object({
    action: Type.Literal('startLocal'),
    dataDir: Type.String({ minLength: 1, maxLength: 2048 }),
    port: Type.Optional(Type.Integer({ minimum: 1, maximum: 65535 })),
  }),
  Type.Object({ action: Type.Literal('skills') }),
  Type.Object({ action: Type.Literal('skillsGet'), name: SkillName }),
  Type.Object({
    action: Type.Literal('skillsFile'),
    name: SkillName,
    path: Type.String({ minLength: 1, maxLength: 1024 }),
  }),
  Type.Object({
    action: Type.Literal('skillsSetEnabled'),
    name: SkillName,
    enabled: Type.Boolean(),
  }),
  Type.Object({ action: Type.Literal('skillsDelete'), name: PersonalItemNameSchema }),
  Type.Object({ action: Type.Literal('builtinRestore'), id: BuiltinIdSchema }),
  Type.Object({ action: Type.Literal('builtinDismissBackup'), id: BuiltinIdSchema }),
  Type.Object({ action: Type.Literal('roles') }),
  Type.Object({
    action: Type.Literal('rolesPut'),
    id: RoleIdSchema,
    title: Type.String({ minLength: 1, maxLength: 256 }),
    allows: Type.Object(
      {
        tools: Type.Array(RoleToolSchema, { maxItems: 16 }),
        skills: Type.Array(SkillName, { maxItems: 128 }),
      },
      { additionalProperties: false },
    ),
  }),
  Type.Object({ action: Type.Literal('agents') }),
  Type.Object({
    action: Type.Literal('agentsSetEnabled'),
    name: SubagentNameSchema,
    enabled: Type.Boolean(),
  }),
  Type.Object({
    action: Type.Literal('agentsSetPermissions'),
    name: SubagentNameSchema,
    permissions: Type.Union([SubagentPermissionsSchema, Type.Null()]),
  }),
  Type.Object({ action: Type.Literal('agentsDelete'), name: PersonalItemNameSchema }),
  Type.Object({
    action: Type.Literal('agentsPut'),
    name: PersonalItemNameSchema,
    description: Type.String({ minLength: 1, maxLength: 2048 }),
    tools: Type.Array(RoleToolSchema, { maxItems: 16 }),
    model: Type.Union([Type.String({ minLength: 1, maxLength: 256 }), Type.Null()]),
    systemPrompt: Type.String({ minLength: 1, maxLength: 16000 }),
  }),
  Type.Object({ action: Type.Literal('mcpStatus') }),
  Type.Object({ action: Type.Literal('mcpServers') }),
  Type.Object({ action: Type.Literal('mcpConnect'), serverId: McpServerIdSchema }),
  Type.Object({
    action: Type.Literal('mcpAuthStart'),
    serverId: McpServerIdSchema,
    force: Type.Optional(Type.Boolean()),
  }),
  Type.Object({
    action: Type.Literal('mcpAuthComplete'),
    serverId: McpServerIdSchema,
    input: Type.String({ minLength: 1, maxLength: 8192 }),
  }),
  Type.Object({ action: Type.Literal('mcpLogout'), serverId: McpServerIdSchema }),
  Type.Object({ action: Type.Literal('mcpServerTools'), serverId: McpServerIdSchema }),
  Type.Object({ action: Type.Literal('mcpUpsert'), ...McpUpsertFieldsSchema.properties }),
  Type.Object({
    action: Type.Literal('mcpSetEnabled'),
    serverId: Type.String({ minLength: 1, maxLength: 128 }),
    enabled: Type.Boolean(),
  }),
  Type.Object({
    action: Type.Literal('mcpRemove'),
    serverId: Type.String({ minLength: 1, maxLength: 128 }),
  }),
  McpApprovalRequestSchema,
  PluginRequestSchema,
  PluginConsentRequestSchema,
  PluginRuntimeRequestSchema,
  PluginFileHandlerRequestSchema,
  PluginContributionRequestSchema,
  PluginSurfaceRequestSchema,
]);
export type ServiceRequest = Static<typeof ServiceRequestSchema>;

export type ServiceEvent =
  | { type: 'status'; status: ServiceStatusView }
  /**
   * Plugins, skills, roles, subagents or MCP servers changed, possibly from another client: reload
   * lists.
   */
  | { type: 'extensions' }
  /** A plugin consent was given, revoked or answered, or a plugin call started waiting for one. */
  | { type: 'pluginConsents' }
  /** What the slots offer changed (`/v1/ui/contributions`): a plugin, a command or the layout. */
  | { type: 'contributions' }
  /** A plugin asked its open views to reload; each sends its view a `refresh` event. */
  | { type: 'pluginViews'; pluginId: string }
  /** A plugin channel has a new value; mounted surfaces following it read it again. */
  | { type: 'pluginSurfaces'; pluginId: string; channel: string }
  /**
   * A plugin's runtime opened its own view or surface during a command the user started; only
   * the panel window gets it and opens it.
   */
  | { type: 'pluginOpen'; pluginId: string; target: PluginOpenTarget; context?: PluginOpenContext }
  | { type: 'notice'; text: string; kind: 'info' | 'warning' | 'error' };

export interface ServiceBridge
  extends
    ServicePluginBridge,
    ServicePluginConsentBridge,
    ServicePluginRuntimeBridge,
    ServicePluginFileHandlerBridge,
    ServicePluginContributionBridge,
    ServicePluginSurfaceBridge,
    ServiceMcpApprovalBridge {
  syncDevelopment: () => Promise<DevelopmentSyncResponse>;
  status: () => Promise<ServiceStatusView>;
  connect: (dataDir: string) => Promise<ServiceStatusView>;
  disconnect: () => Promise<ServiceStatusView>;
  startLocal: (dataDir: string, port?: number) => Promise<ServiceStatusView>;
  skills: () => Promise<{ skills: unknown[]; diagnostics: unknown[] }>;
  /** One catalog skill (null when it left the catalog) with its folder's files. */
  skill: (name: string) => Promise<{ skill: unknown; files: string[]; truncated: boolean }>;
  /** One text file of a skill folder; null content with the reason for binary or large files. */
  skillFile: (
    name: string,
    path: string,
  ) => Promise<{ path: string; content: string | null; reason: 'binary' | 'too_large' | null }>;
  setSkillEnabled: (name: string, enabled: boolean) => Promise<{ name: string; enabled: boolean }>;
  /** Deletes a Personal skill's files; built-in, plugin and shared skills are refused. */
  deleteSkill: (name: string) => Promise<{ name: string; deleted: true }>;
  /** Backs up the user's copy of a built-in resource, then reinstalls the shipped version. */
  restoreBuiltin: (id: string) => Promise<{
    id: string;
    /** Where the replaced copy was saved; null when there was no copy to back up. */
    backupPath: string | null;
    builtin: BuiltinStatusWire;
  }>;
  /** Dismisses the notice that an update replaced the user's copy of a built-in skill. */
  dismissBuiltinBackup: (id: string) => Promise<{ id: string; builtin: BuiltinStatusWire }>;
  roles: () => Promise<{ roles: unknown[] }>;
  putRole: (input: {
    id: string;
    title: string;
    allows: {
      tools: Array<'read' | 'write' | 'edit' | 'bash' | 'command'>;
      skills: string[];
    };
  }) => Promise<{ role: unknown }>;
  /** The subagent catalog, and the ~/.atd/agents files that did not load with why. */
  agents: () => Promise<{ agents: unknown[]; diagnostics: unknown[] }>;
  /** Turns a catalog subagent on or off for later runs. */
  setAgentEnabled: (name: string, enabled: boolean) => Promise<{ name: string; enabled: boolean }>;
  /** Saves a catalog subagent's permissions for later runs; null restores its defaults. */
  setAgentPermissions: (
    name: string,
    permissions: SubagentPermissions | null,
  ) => Promise<AgentPermissionsWire>;
  putAgent: (input: {
    name: string;
    description: string;
    tools: Array<'read' | 'write' | 'edit' | 'bash' | 'command'>;
    model: string | null;
    systemPrompt: string;
  }) => Promise<{ agent: unknown }>;
  /** Deletes a Personal subagent's file; plugin subagents are refused. */
  deleteAgent: (name: string) => Promise<{ name: string; deleted: true }>;
  /** Status rows, and whether the one-time launch approval notice still shows. */
  mcpStatus: () => Promise<{ servers: unknown[]; approvalNotice: boolean }>;
  /** The configured MCP records (transport, command or URL, auth) behind the status rows. */
  mcpServers: () => Promise<{ servers: unknown[] }>;
  mcpConnect: (serverId: string) => Promise<{ ok: boolean }>;
  mcpAuthStart: (
    serverId: string,
    options?: { force?: boolean },
  ) => Promise<{
    serverId: string;
    authenticated: boolean;
    authorizationUrl: string | null;
    mode: string;
  }>;
  mcpAuthComplete: (serverId: string, input: string) => Promise<{ ok: boolean }>;
  mcpLogout: (serverId: string) => Promise<{ ok: boolean }>;
  mcpServerTools: (serverId: string) => Promise<McpServerToolsResponse>;
  mcpUpsert: (input: McpUpsertInput) => Promise<{ servers: unknown[] }>;
  mcpSetEnabled: (serverId: string, enabled: boolean) => Promise<{ servers: unknown[] }>;
  mcpRemove: (serverId: string) => Promise<{ servers: unknown[] }>;
  onChange: (listener: (event: ServiceEvent) => void) => () => void;
}
