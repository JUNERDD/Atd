import { listPlugins } from '@atd/agent-client';
import type { CallParams, NativeBridge } from '../native-bridge/client';
import type { NativeConnection } from './native-connection';

/**
 * Closes the standalone surfaces (`window`, `panel`) of plugins that were switched off or removed:
 * the shell keeps them open until told. The panel follows which are open from the shell's
 * `pluginSurface.state` broadcasts, and on every `extensions` invalidation and stream connection
 * reads the plugin list and closes each open surface whose plugin is no longer listed as enabled.
 * Only the newest read applies; a failed one closes nothing until the next.
 */
export function closeSurfacesOfOffPlugins(
  native: NativeBridge,
  connection: NativeConnection,
): void {
  const open = new Map<string, CallParams<'pluginSurface.close'>>();
  let requested = 0;
  native.on('pluginSurface.state', ({ pluginId, surface, open: shown }) => {
    const key = `${pluginId}/${surface}`;
    if (shown) open.set(key, { pluginId, surface });
    else open.delete(key);
  });
  const sweep = () => {
    if (open.size === 0) return;
    const seq = ++requested;
    void listPlugins(connection.options()).then(
      ({ plugins }) => {
        if (seq !== requested) return;
        const enabled = new Set(plugins.filter((plugin) => plugin.enabled).map(({ id }) => id));
        for (const ref of open.values()) {
          if (enabled.has(ref.pluginId)) continue;
          native.call('pluginSurface.close', ref).catch((error: unknown) => {
            console.error('The native shell did not close a plugin surface:', error);
          });
        }
      },
      () => undefined,
    );
  };
  connection.onInvalidate((frame) => {
    if (frame.scope === 'extensions') sweep();
  });
  connection.onConnected(sweep);
}
