import type { PluginSurfacesBridge } from '../client/plugin-surfaces-contract';
import type { SettingsBridge } from '../client/settings-contract';
import type { NativeBridge } from '../native-bridge/client';
import type { NativeConnection } from './native-connection';
import { closeSurfacesOfOffPlugins } from './plugin-surface-closer';
import { pushPluginTheme } from './plugin-theme-push';

/**
 * Plugin surfaces as each window's host provides them (C36): any window's page can open a
 * standalone surface through the shell, and the panel, the one writer of app-wide pushes, also
 * pushes the plugin theme for the pages the shell hosts (`pushPluginTheme`) and closes the open
 * surfaces of plugins switched off or removed (`closeSurfacesOfOffPlugins`).
 */
export function nativePluginSurfaces(
  native: NativeBridge,
  connection: NativeConnection,
  settings: { bridge: SettingsBridge; loaded: () => boolean },
  surface: 'panel' | 'settings' | 'onboarding' | 'view',
): { pluginSurfaces: PluginSurfacesBridge } {
  if (surface === 'panel') {
    pushPluginTheme(native, settings);
    closeSurfacesOfOffPlugins(native, connection);
  }
  return {
    pluginSurfaces: {
      open: async (request) => void (await native.call('pluginSurface.open', request)),
      cancelOpening: async (request) =>
        void (await native.call('pluginSurface.cancelOpening', request)),
    },
  };
}
