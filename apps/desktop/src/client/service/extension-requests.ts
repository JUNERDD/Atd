import {
  deleteAtdAgent,
  deleteSkill,
  dismissBuiltinBackup,
  getSkill,
  listAtdAgents,
  listRoles,
  listSkills,
  mcpAuthComplete,
  mcpAuthStart,
  mcpConnect,
  mcpLogout,
  mcpRecords,
  mcpRemoveServer,
  mcpServerTools,
  mcpSetServerEnabled,
  mcpStatus,
  mcpUpsertServer,
  putAtdAgent,
  putRole,
  readSkillFile,
  restoreBuiltin,
  setAtdAgentEnabled,
  setAtdAgentPermissions,
  setSkillEnabled,
  type AgentClientOptions,
  syncDevelopmentData,
} from '@atd/agent-client';
import type { ServiceRequest } from './ipc';
import { handleMcpApprovalRequest, type RequestMcpApproval } from './mcp-approval-requests';
import { handlePluginConsentRequest } from './plugin-consent-requests';
import { handlePluginContributionRequest } from './plugin-contribution-requests';
import { handlePluginSurfaceRequest } from './plugin-surface-requests';
import { handlePluginFileHandlerRequest } from './plugin-file-handlers';
import { handlePluginRequest } from './plugin-requests';
import { handlePluginRuntimeRequest, type RequestPluginTrust } from './plugin-runtime-requests';

/** Service bridge requests about extensions; connection lifecycle stays with each host. */
export type ExtensionRequest = Exclude<
  ServiceRequest,
  { action: 'status' | 'connect' | 'disconnect' | 'startLocal' }
>;

/** What each host serves in its own way: its browser, and its native approval confirmations. */
export interface ExtensionHost {
  /** Shows an MCP authorization page. */
  openExternal: (url: string) => Promise<void>;
  requestMcpApproval: RequestMcpApproval;
  requestPluginTrust: RequestPluginTrust;
}

/**
 * Plugins, skills, roles, subagents, built-ins and MCP servers over the service API, for the macOS
 * shell's page (`native-host`).
 */
export async function handleExtensionRequest(
  options: AgentClientOptions | null,
  request: ExtensionRequest,
  host: ExtensionHost,
): Promise<unknown> {
  if (!options) throw new Error('The service is not connected.');
  switch (request.action) {
    case 'syncDevelopment':
      return syncDevelopmentData(options);
    case 'skills':
      return listSkills(options);
    case 'skillsGet':
      return getSkill(options, request.name);
    case 'skillsFile':
      return readSkillFile(options, request.name, request.path);
    case 'skillsSetEnabled':
      return setSkillEnabled(options, request.name, request.enabled);
    case 'skillsDelete':
      return deleteSkill(options, request.name);
    case 'builtinRestore':
      return restoreBuiltin(options, request.id);
    case 'builtinDismissBackup':
      return dismissBuiltinBackup(options, request.id);
    case 'roles':
      return listRoles(options);
    case 'rolesPut':
      return putRole(options, { id: request.id, title: request.title, allows: request.allows });
    case 'agents':
      return listAtdAgents(options);
    case 'agentsSetEnabled':
      return setAtdAgentEnabled(options, request.name, request.enabled);
    case 'agentsSetPermissions':
      return setAtdAgentPermissions(options, request.name, request.permissions);
    case 'agentsDelete':
      return deleteAtdAgent(options, request.name);
    case 'agentsPut':
      return putAtdAgent(options, {
        name: request.name,
        description: request.description,
        tools: request.tools,
        model: request.model,
        systemPrompt: request.systemPrompt,
      });
    case 'mcpStatus':
      return mcpStatus({ options });
    case 'mcpServers':
      return mcpRecords({ options });
    case 'mcpConnect':
      return mcpConnect({ options }, { serverId: request.serverId });
    case 'mcpAuthStart': {
      const result = await mcpAuthStart(
        { options },
        { serverId: request.serverId, ...(request.force ? { force: true } : {}) },
      );
      if (result.authorizationUrl) {
        const url = new URL(result.authorizationUrl);
        if (!['http:', 'https:'].includes(url.protocol))
          throw new Error('Only web links can be opened.');
        await host.openExternal(url.href);
      }
      return result;
    }
    case 'mcpAuthComplete': {
      const result = await mcpAuthComplete(
        { options },
        { serverId: request.serverId, input: request.input },
      );
      return { ok: result.authenticated };
    }
    case 'mcpLogout':
      return mcpLogout({ options }, { serverId: request.serverId });
    case 'mcpServerTools':
      return mcpServerTools({ options }, request.serverId);
    case 'mcpUpsert':
      // The form edits no env or header values: leaving both maps out keeps the stored ones, and
      // the service refuses a command or URL change those kept values must not follow.
      return mcpUpsertServer({ options }, request.serverId, {
        transport: request.transport,
        auth: request.auth,
        ...(request.command === undefined ? {} : { command: request.command }),
        ...(request.args === undefined ? {} : { args: request.args }),
        ...(request.url === undefined ? {} : { url: request.url }),
        ...(request.exposure === undefined ? {} : { exposure: request.exposure }),
        ...(request.exposeResources === undefined
          ? {}
          : { exposeResources: request.exposeResources }),
      });
    case 'mcpSetEnabled':
      return mcpSetServerEnabled({ options }, request.serverId, request.enabled);
    case 'mcpRemove':
      return mcpRemoveServer({ options }, request.serverId);
    case 'mcpRequestApproval':
    case 'mcpWithdrawApproval':
    case 'mcpDismissApprovalNotice':
      return handleMcpApprovalRequest(options, request, host.requestMcpApproval);
    case 'plugins':
    case 'pluginsGet':
    case 'pluginsSetEnabled':
    case 'pluginsSetItemEnabled':
    case 'pluginsConfigure':
    case 'pluginsSettings':
    case 'pluginsDuplicate':
    case 'pluginsPreview':
    case 'pluginsUpdatePreview':
    case 'pluginsReadPreview':
    case 'pluginsInstall':
    case 'pluginCatalog':
    case 'pluginPrerequisitesCheck':
    case 'pluginsUninstall':
    case 'pluginShortcuts':
    case 'pluginShortcutsDecide':
      return handlePluginRequest(options, request);
    case 'pluginPermissions':
    case 'pluginConsentsAllow':
    case 'pluginConsentRevoke':
    case 'pluginResident':
    case 'pluginReviewAccept':
    case 'pluginConsentsPending':
    case 'pluginConsentAnswer':
    case 'pluginConsentPresence':
      return handlePluginConsentRequest(options, request);
    case 'pluginRuntime':
    case 'pluginRuntimeRestart':
    case 'pluginRuntimeStop':
    case 'pluginTrustRequest':
    case 'pluginTrustWithdraw':
    case 'pluginDevelopmentFollow':
    case 'pluginDevelopmentReinstall':
    case 'pluginCommandRun':
      return handlePluginRuntimeRequest(options, request, host.requestPluginTrust);
    case 'pluginFileHandlers':
    case 'pluginFileHandoff':
      return handlePluginFileHandlerRequest(options, request);
    case 'uiContributions':
    case 'pluginViewEvent':
      return handlePluginContributionRequest(options, request);
    case 'pluginSurfaceDescribe':
    case 'pluginSurfaceInvoke':
    case 'pluginChannelRead':
      return handlePluginSurfaceRequest(options, request);
    default: {
      const _exhaustive: never = request;
      throw new Error(`Unsupported service action: ${JSON.stringify(_exhaustive)}`);
    }
  }
}
