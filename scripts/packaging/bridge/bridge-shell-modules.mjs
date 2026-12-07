// Loads the shell modules' control-stream wire schema from packages/agent-contracts.
import { loadContract } from './contract-schema.mjs';

export async function shellModulesSchema() {
  const wire = await loadContract('capabilities-shell-wire.ts');
  const defs = {};
  for (const [name, schema] of Object.entries(wire.SHELL_WIRE_DEFINITIONS))
    defs[name] = JSON.parse(JSON.stringify(schema));
  return { $defs: defs, 'x-shell': wire.shellModuleManifest() };
}
