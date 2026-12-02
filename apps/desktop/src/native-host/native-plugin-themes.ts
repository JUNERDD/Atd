import { getPluginThemes } from '@atd/agent-client';
import type { PluginThemesResponse } from '@atd/agent-contracts';
import type { NativeConnection } from './native-connection';

export interface PluginThemesLoader {
  /** The last list the service answered; null until the first one arrives. */
  current: () => PluginThemesResponse | null;
  /**
   * Reloads once the language the window shows changes, since the service titles the themes in
   * it; the first call only records it.
   */
  follow: (language: string) => void;
}

/**
 * The installed plugin themes for one window (`GET /v1/plugin-themes`), loaded on every stream
 * connection and again on each `extensions` invalidation, which every plugin change announces.
 * Only the newest load applies. A failed load keeps the list the window had, so a chosen theme
 * does not drop to the built-in colors while the service is briefly away; the next connection or
 * plugin change loads it again.
 */
export function nativePluginThemes(
  connection: NativeConnection,
  changed: () => void,
): PluginThemesLoader {
  let themes: PluginThemesResponse | null = null;
  let language: string | null = null;
  let requested = 0;
  const reload = () => {
    const seq = ++requested;
    void getPluginThemes(connection.options()).then(
      (next) => {
        if (seq !== requested) return;
        themes = next;
        changed();
      },
      () => undefined,
    );
  };
  connection.onInvalidate((frame) => {
    if (frame.scope === 'extensions') reload();
  });
  connection.onConnected(reload);
  return {
    current: () => themes,
    follow: (next) => {
      const previous = language;
      language = next;
      if (previous !== null && previous !== next) reload();
    },
  };
}
