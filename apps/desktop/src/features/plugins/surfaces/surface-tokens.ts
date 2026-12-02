import { useSyncExternalStore } from 'react';
import { PLUGIN_THEME_TOKENS, type PluginSurfaceTokens } from '@atd/agent-contracts';

/**
 * The current computed value of each plugin-theme token (`PLUGIN_THEME_TOKENS`) on the root
 * element, which surfaces receive in their host context. The tokens move with the color scheme
 * (the root's `dark` class) and with a plugin theme (custom properties on the root's style), so
 * one observer of the root's attributes re-reads them for every mounted surface.
 */

/** Longest value the host context carries (`PluginSurfaceTokensSchema`). */
const VALUE_MAX = 256;

let shown: { signature: string; tokens: PluginSurfaceTokens } | null = null;
/** Whether the root changed since the tokens were last read. */
let stale = true;
let observer: MutationObserver | null = null;
const listeners = new Set<() => void>();

function read(): PluginSurfaceTokens {
  const style = getComputedStyle(document.documentElement);
  const tokens: PluginSurfaceTokens = {};
  for (const token of PLUGIN_THEME_TOKENS) {
    const value = style.getPropertyValue(`--${token}`).trim();
    if (value && value.length <= VALUE_MAX) tokens[token] = value;
  }
  return tokens;
}

/** The tokens now, the same object until a value changes. */
export function currentThemeTokens(): PluginSurfaceTokens {
  if (shown && !stale) return shown.tokens;
  const tokens = read();
  const signature = JSON.stringify(tokens);
  if (shown?.signature !== signature) shown = { signature, tokens };
  stale = false;
  return shown.tokens;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!observer) {
    observer = new MutationObserver(() => {
      stale = true;
      for (const notify of listeners) notify();
    });
    observer.observe(document.documentElement, { attributes: true });
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    observer?.disconnect();
    observer = null;
    stale = true;
  };
}

/** The theme tokens; the component re-renders when one changes. */
export function useThemeTokens(): PluginSurfaceTokens {
  return useSyncExternalStore(subscribe, currentThemeTokens);
}
