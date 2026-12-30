import {
  AUTOMATION_TOOL,
  COMPUTER_TOOL,
  CONFIGURE_MCP_TOOL,
  LIST_MCP_TOOL,
  LOAD_SKILL_TOOL,
  MEMORY_READ_TOOLS,
  MEMORY_WRITE_TOOLS,
  SHOW_UI_TOOL,
  UPDATE_UI_TOOL,
  WEB_FETCH_TOOL,
  WEB_SEARCH_TOOL,
  type TelemetryBucket,
} from '@atd/agent-contracts';
import { APP_TOOL } from './apps/tool-name.js';
import { mcpProxyNamespace } from './mcp/proxy-names.js';
import { MCP_RESOURCE_TOOLS } from './mcp/resource-tools.js';
import { PLUGIN_TOOL } from './plugins/authoring/tool-name.js';
import { isPluginToolName } from './plugins/tools/details.js';
import { SUBAGENT_TOOL } from './subagents/tool-contract.js';

/** Tool names can embed private identifiers. Only return categories from the shared catalog. */
export function toolFamily(name: string): TelemetryBucket<'tool_family'> {
  if (isPluginToolName(name) || name === PLUGIN_TOOL) return 'plugin';
  if (
    mcpProxyNamespace(name) !== null ||
    MCP_RESOURCE_TOOLS.includes(name) ||
    name === CONFIGURE_MCP_TOOL ||
    name === LIST_MCP_TOOL
  )
    return 'mcp';
  if (MEMORY_READ_TOOLS.includes(name) || MEMORY_WRITE_TOOLS.includes(name)) return 'memory';
  switch (name) {
    case 'read':
    case 'write':
    case 'edit':
    case 'find':
    case 'ls':
    case 'grep':
      return 'files';
    case 'bash':
      return 'shell';
    case 'command':
      return 'command';
    case AUTOMATION_TOOL:
      return 'automation';
    case WEB_FETCH_TOOL:
    case WEB_SEARCH_TOOL:
      return 'web';
    case COMPUTER_TOOL:
      return 'computer';
    case APP_TOOL:
      return 'app';
    case SHOW_UI_TOOL:
    case UPDATE_UI_TOOL:
      return 'view';
    case SUBAGENT_TOOL:
      return 'subagent';
    case LOAD_SKILL_TOOL:
      return 'skill';
    default:
      return 'other';
  }
}
