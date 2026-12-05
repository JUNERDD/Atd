/**
 * How Atd asks for each capability a plugin declares, mirrored from the capability registry
 * (`packages/agent-contracts/src/capabilities-modules.ts` and `capabilities-shell-modules.ts`,
 * the `tier` of each op) and the review tiers in the docs (`plugin-runtime.md`). The website does
 * not depend on the contracts package, so keep this table in step with the registry: the build
 * fails on an op it does not list, rather than guessing how Atd would ask.
 *
 * - `open`: no permission needed; declaring it is enough.
 * - `gesture`: only when the user acts, each time.
 * - `grant`: allowed once per module, revocable.
 * - `sensitive`: allowed explicitly, revocable.
 */
export type CapabilityTier = 'open' | 'gesture' | 'grant' | 'sensitive';

const CAPABILITY_TIERS: Readonly<Record<string, CapabilityTier>> = {
  'ai.generate': 'grant',
  'ai.stream': 'grant',
  'agent.run': 'grant',
  'agent.tasks.create': 'grant',
  'agent.tasks.continue': 'grant',
  'agent.message': 'gesture',
  'memory.search': 'grant',
  'memory.read': 'grant',
  'memory.write': 'grant',
  'web.search': 'grant',
  'web.fetch': 'grant',
  'net.fetch': 'grant',
  'mcp.listTools': 'grant',
  'mcp.callTool': 'grant',
  'notifications.show': 'grant',
  'status.set': 'open',
  'ui.open': 'open',
  'resources.read': 'open',
  'resources.write': 'open',
  'files.pick': 'gesture',
  'files.save': 'gesture',
  'links.open': 'gesture',
  'clipboard.read': 'sensitive',
  'clipboard.write': 'grant',
  'selection.read': 'sensitive',
};

/** The tier Atd asks `op` at, or null for an op this table does not know. */
export function capabilityTier(op: string): CapabilityTier | null {
  return Object.hasOwn(CAPABILITY_TIERS, op) ? (CAPABILITY_TIERS[op] ?? null) : null;
}

/** The module an op belongs to (`net` for `net.fetch`): Atd grants and revokes by module. */
export function capabilityModule(op: string): string {
  return op.split('.')[0] ?? op;
}
