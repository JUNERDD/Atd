import type { RendererPlatform } from '../../window-state';

const NARROW_PANEL = 420;
const WIDE_PANEL = 640;

const COMPACT_WINDOWS_HEADER = { foldActions: true, inlinePluginCap: 0 } as const;
const FOLDED_PLUGINS = { foldActions: false, inlinePluginCap: 0 } as const;
const MEDIUM_MAC_HEADER = { foldActions: false, inlinePluginCap: 2 } as const;
const WIDE_HEADER = { foldActions: false, inlinePluginCap: 3 } as const;

/** Both the panel and the Interface layout preview follow these widths. */
export const PANEL_HEADER_WIDTH_QUERIES = [NARROW_PANEL, WIDE_PANEL].map(
  (width) => `(min-width: ${width}px)`,
);

/** Stable snapshots for the window's media queries and the preview slice's measured width. */
export function panelHeaderLayout(width: number, platform: RendererPlatform) {
  if (width >= WIDE_PANEL) return WIDE_HEADER;
  if (platform === 'win32') {
    return width < NARROW_PANEL ? COMPACT_WINDOWS_HEADER : FOLDED_PLUGINS;
  }
  return width < NARROW_PANEL ? FOLDED_PLUGINS : MEDIUM_MAC_HEADER;
}
