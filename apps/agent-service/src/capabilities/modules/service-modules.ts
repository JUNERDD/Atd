import type { Logger } from '../../logging.js';
import type { McpAuthority, McpAuthorityDeps } from '../../mcp/authority.js';
import type { ServicePaths } from '../../storage.js';
import type { ModuleRegistry } from '../registry.js';
import { aiModule } from './ai.js';
import { mcpModule } from './mcp.js';
import { memoryModule } from './memory.js';
import { webModule } from './web.js';

export interface ServiceModuleDeps {
  paths: ServicePaths;
  log: Logger;
  /** The profile's MCP authority identity, the one the MCP routes resolve (server-routes.ts). */
  mcp: McpAuthorityDeps;
}

/**
 * Registers the modules the service hosts from these implementations on the capability layer's
 * registry, for plugin consumers and every user app's backend, migrated or not (an app that has
 * not migrated is authorized by apps/legacy-permissions.ts). The registrations last for the
 * service's life. `agent` is registered apart, once the run manager exists (plugin-services.ts
 * `attachAgent`). The MCP authority still loads on first use, as it does for the MCP routes.
 */
export function registerServiceModules(modules: ModuleRegistry, deps: ServiceModuleDeps): void {
  const mcp = async (): Promise<McpAuthority> => {
    const { McpAuthority } = await import('../../mcp/authority.js');
    return McpAuthority.authorityFor(deps.mcp);
  };
  modules.register('ai', aiModule(deps.paths), 'service');
  modules.register('memory', memoryModule(deps.paths.agentDir, deps.log), 'service');
  modules.register('web', webModule(), 'service');
  modules.register('mcp', mcpModule(mcp), 'service');
}
