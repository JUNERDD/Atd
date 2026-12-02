import type {
  PluginRuntimeListResponse,
  PluginRuntimeStatus,
  RuntimeState,
} from '@atd/agent-contracts';
import { RUNTIME_LIMITS } from './limits.js';
import type { RuntimeManager } from './manager.js';
import type { RuntimeSpec } from './source.js';

/** One plugin's runtime as the plugin page and the menu bar show it; its newest process leads. */
export async function runtimeStatus(
  manager: RuntimeManager,
  spec: RuntimeSpec,
): Promise<PluginRuntimeStatus> {
  const newest = manager.instances(spec.pluginId).at(-1);
  const health = manager.health(spec.pluginId);
  const trust = await manager.trust.state(spec);
  let state: RuntimeState = 'stopped';
  if (health?.failed) state = 'failed';
  else if (newest) state = !newest.alive ? 'stopping' : newest.registry ? 'running' : 'starting';
  const { usage, warning } = newest?.watch ?? {};
  return {
    pluginId: spec.pluginId,
    name: spec.name,
    state,
    tier: newest?.tier ?? (trust === 'trusted' ? 'trusted' : 'sandboxed'),
    trust,
    resident: spec.resident,
    ...(newest ? { revision: newest.revision, startedAt: newest.process.startedAt } : {}),
    limits: { rssBytes: RUNTIME_LIMITS.rssBytes, cpuPercent: RUNTIME_LIMITS.cpuPercent },
    ...(usage ? { usage } : {}),
    ...(warning ? { warning } : {}),
    ...(health?.failure ? { failure: health.failure.toWire() } : {}),
  };
}

/** Every runtime that runs or failed, read anew, and the resident count's reminder threshold. */
export async function runtimeList(manager: RuntimeManager): Promise<PluginRuntimeListResponse> {
  const specs = await manager.specs.read();
  const shown = specs.filter(
    (spec) =>
      manager.instances(spec.pluginId).length > 0 || manager.health(spec.pluginId)?.failed === true,
  );
  return {
    runtimes: await Promise.all(shown.map((spec) => runtimeStatus(manager, spec))),
    residentReminderAt: RUNTIME_LIMITS.residentReminderAt,
  };
}
