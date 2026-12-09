import type { ServiceBridge, ServiceEvent, ServiceRequest } from './ipc';
import { pluginConsentBridge } from './plugin-consent-requests';
import { pluginContributionBridge } from './plugin-contribution-requests';
import { pluginFileHandlerBridge } from './plugin-file-handlers';
import { pluginRuntimeBridge } from './plugin-runtime-requests';
import { pluginSurfaceBridge } from './plugin-surface-requests';

/**
 * The service bridge over a transport, which the host (`native-host`) routes to the service. The
 * transport answers `unknown`; each method states the result its request produces.
 */
export function createServiceBridge(
  transport: (request: ServiceRequest) => Promise<unknown>,
  listen: (listener: (event: ServiceEvent) => void) => () => void,
): ServiceBridge {
  const invoke = <T>(request: ServiceRequest) => transport(request) as Promise<T>;
  return {
    status: () => invoke({ action: 'status' }),
    connect: (dataDir) => invoke({ action: 'connect', dataDir }),
    disconnect: () => invoke({ action: 'disconnect' }),
    startLocal: (dataDir, port) =>
      invoke({ action: 'startLocal', dataDir, ...(port !== undefined ? { port } : {}) }),
    skills: () => invoke({ action: 'skills' }),
    syncDevelopment: () => invoke({ action: 'syncDevelopment' }),
    skill: (name) => invoke({ action: 'skillsGet', name }),
    skillFile: (name, path) => invoke({ action: 'skillsFile', name, path }),
    setSkillEnabled: (name, enabled) => invoke({ action: 'skillsSetEnabled', name, enabled }),
    deleteSkill: (name) => invoke({ action: 'skillsDelete', name }),
    restoreBuiltin: (id) => invoke({ action: 'builtinRestore', id }),
    dismissBuiltinBackup: (id) => invoke({ action: 'builtinDismissBackup', id }),
    roles: () => invoke({ action: 'roles' }),
    putRole: (input) => invoke({ action: 'rolesPut', ...input }),
    agents: () => invoke({ action: 'agents' }),
    setAgentEnabled: (name, enabled) => invoke({ action: 'agentsSetEnabled', name, enabled }),
    setAgentPermissions: (name, permissions) =>
      invoke({ action: 'agentsSetPermissions', name, permissions }),
    deleteAgent: (name) => invoke({ action: 'agentsDelete', name }),
    putAgent: (input) => invoke({ action: 'agentsPut', ...input }),
    mcpStatus: () => invoke({ action: 'mcpStatus' }),
    mcpServers: () => invoke({ action: 'mcpServers' }),
    mcpConnect: (serverId) => invoke({ action: 'mcpConnect', serverId }),
    mcpAuthStart: (serverId, options) =>
      invoke({
        action: 'mcpAuthStart',
        serverId,
        ...(options?.force ? { force: true } : {}),
      }),
    mcpAuthComplete: (serverId, input) => invoke({ action: 'mcpAuthComplete', serverId, input }),
    mcpLogout: (serverId) => invoke({ action: 'mcpLogout', serverId }),
    mcpServerTools: (serverId) => invoke({ action: 'mcpServerTools', serverId }),
    mcpUpsert: (input) => invoke({ action: 'mcpUpsert', ...input }),
    mcpSetEnabled: (serverId, enabled) => invoke({ action: 'mcpSetEnabled', serverId, enabled }),
    mcpRemove: (serverId) => invoke({ action: 'mcpRemove', serverId }),
    mcpRequestApproval: (serverId) => invoke({ action: 'mcpRequestApproval', serverId }),
    mcpWithdrawApproval: (serverId) => invoke({ action: 'mcpWithdrawApproval', serverId }),
    mcpDismissApprovalNotice: () => invoke({ action: 'mcpDismissApprovalNotice' }),
    plugins: () => invoke({ action: 'plugins' }),
    plugin: (id) => invoke({ action: 'pluginsGet', id }),
    setPluginEnabled: (id, enabled) => invoke({ action: 'pluginsSetEnabled', id, enabled }),
    setPluginItemEnabled: (input) => invoke({ action: 'pluginsSetItemEnabled', ...input }),
    configurePlugin: (id, values) => invoke({ action: 'pluginsConfigure', id, values }),
    setPluginSettings: (id, values) => invoke({ action: 'pluginsSettings', id, values }),
    duplicatePluginItem: (input) => invoke({ action: 'pluginsDuplicate', ...input }),
    previewPlugin: (source) => invoke({ action: 'pluginsPreview', source }),
    previewPluginUpdate: (id) => invoke({ action: 'pluginsUpdatePreview', id }),
    readPluginPreview: (previewId) => invoke({ action: 'pluginsReadPreview', previewId }),
    installPlugin: (previewId, enable) =>
      invoke({
        action: 'pluginsInstall',
        previewId,
        ...(enable === undefined ? {} : { enable }),
      }),
    pluginCatalog: () => invoke({ action: 'pluginCatalog' }),
    checkPluginPrerequisites: (commands) =>
      invoke({ action: 'pluginPrerequisitesCheck', commands }),
    uninstallPlugin: (id) => invoke({ action: 'pluginsUninstall', id }),
    pluginShortcuts: () => invoke({ action: 'pluginShortcuts' }),
    decidePluginShortcut: (commandId, decision) =>
      invoke({ action: 'pluginShortcutsDecide', commandId, decision }),
    ...pluginConsentBridge(transport),
    ...pluginRuntimeBridge(transport),
    ...pluginFileHandlerBridge(transport),
    ...pluginContributionBridge(transport),
    ...pluginSurfaceBridge(transport),
    onChange: (listener) => listen(listener),
  };
}
