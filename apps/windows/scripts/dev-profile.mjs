import { win32 } from 'node:path';

// Turbo runs the companion service in its package directory. Match Node's profile resolution
// when the development shell changes working directory to launch the rebuilt executable.
export function serviceDataOverride(checkoutRoot, override) {
  const value = override?.trim();
  return value
    ? { AI_AGENT_DATA_DIR: win32.resolve(checkoutRoot, 'apps/agent-service', value) }
    : {};
}
