import type {
  PluginPrerequisiteStatus,
  PluginPrerequisitesCheckResponse,
} from '@atd/agent-contracts';
import { resolveBundledNpx } from '../mcp/bundled-npx.js';
import { probeStdioRuntime } from '../mcp/servers.js';

function toDefinedEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  );
}

/**
 * Read-only local binary check (`POST /v1/plugins/prerequisites/check`). Inspects `PATH` via
 * `stat` without executing any binary, falling back to the bundled `npx` runtime when `npx` is
 * absent from `PATH`.
 */
export async function checkPluginPrerequisites(
  dataDir: string,
  commands: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<PluginPrerequisitesCheckResponse> {
  const probeEnv = toDefinedEnv(env);
  const results = await Promise.all(
    commands.map(async (command): Promise<PluginPrerequisiteStatus> => {
      if (command.includes('/') || command.includes('\\')) {
        return { command, ready: false, resolvedPath: null };
      }
      const probe = await probeStdioRuntime(command, { env: probeEnv });
      if (probe.ok && probe.resolved) {
        return { command, ready: true, via: 'path', resolvedPath: probe.resolved };
      }
      if (command === 'npx' && resolveBundledNpx(dataDir, env) !== null) {
        return { command, ready: true, via: 'bundled', resolvedPath: process.execPath };
      }
      return { command, ready: false, resolvedPath: null };
    }),
  );
  return { results };
}
