import type { SettingsBridge } from '../client/settings-contract';
import type { NativeBridge, PostParams } from '../native-bridge/client';
import { onSystemAppearance, systemAppearance } from '../theme/panel-background/system-appearance';
import { themeChoice } from '../theme/plugin-theme/derive';

/**
 * The panel's push of the plugin theme to the shell (`pluginTheme.set`, C36), which applies it to
 * plugin surface pages it hosts itself: the token sets of the plugin theme that applies in the
 * app, or null while the built-in colors show (the built-in theme is chosen, or the chosen plugin
 * theme is off, missing or unreadable over the panel). It goes out on the first loaded snapshot,
 * again only when it changes, and never while the installed themes are still loading. A new
 * system accent can change whether a theme passes its contrast check, so it is pushed again then.
 */
export function pushPluginTheme(
  native: NativeBridge,
  settings: { bridge: SettingsBridge; loaded: () => boolean },
): void {
  let colors: Parameters<Parameters<SettingsBridge['onChange']>[0]>[0] | null = null;
  let pushed: string | null = null;
  const push = () => {
    if (!colors) return;
    const { accentColor } = systemAppearance();
    const { theme, pluginThemes, panelBackground } = colors;
    const choice = themeChoice(theme, pluginThemes, panelBackground, accentColor);
    if (choice.kind === 'loading') return;
    const params: PostParams<'pluginTheme.set'> = {
      theme:
        choice.kind === 'applied'
          ? {
              light: { ...choice.theme.definition.light },
              dark: { ...choice.theme.definition.dark },
            }
          : null,
    };
    const signature = JSON.stringify(params);
    if (signature === pushed) return;
    pushed = signature;
    native.post('pluginTheme.set', params);
  };
  onSystemAppearance(push);
  settings.bridge.onChange((next) => {
    if (!settings.loaded()) return;
    colors = next;
    push();
  });
}
