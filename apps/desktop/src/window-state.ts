/**
 * Window state on the root element for styles: `data-window-active="false"` turns the glass
 * surfaces into their dimmed fill (`surface-glass` in `@atd/ui`), `data-window-visible="false"`
 * marks a panel the shell hid at alpha 0, which keeps running, and
 * `data-reduced-transparency="true"` carries the system's Reduce transparency setting, which WebKit
 * does not expose as a media feature. Unset reads as active, visible and transparent.
 */
export type RendererPlatform = 'darwin' | 'win32';

/** WebView2 supplies the platform before any modules run. WKWebView uses the original default. */
export function rendererPlatform(): RendererPlatform {
  if (typeof window === 'undefined') return 'darwin';
  const marker = (window as Window & { readonly __atdPlatform?: unknown }).__atdPlatform;
  if (marker === 'win32' || marker === 'darwin') return marker;
  return window.desktop?.platform === 'win32' ? 'win32' : 'darwin';
}

export function isPrimaryModifier(
  event: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey'>,
  platform: string = rendererPlatform(),
) {
  return platform === 'darwin' ? event.metaKey : event.ctrlKey;
}

// Windows does not advertise the native modifier hook until the shell implements it.
export function supportsModifierDoubleTap(platform: string = rendererPlatform()) {
  return platform === 'darwin';
}

const activeListeners = new Set<(active: boolean) => void>();
const visibleListeners = new Set<() => void>();

export function setWindowActive(active: boolean) {
  document.documentElement.dataset.windowActive = String(active);
  for (const listener of activeListeners) listener(active);
}

/** Every time the shell reports the window becoming key or resigning it; returns the unsubscribe. */
export function onWindowActive(listener: (active: boolean) => void): () => void {
  activeListeners.add(listener);
  return () => activeListeners.delete(listener);
}

export function setWindowVisible(visible: boolean) {
  document.documentElement.dataset.windowVisible = String(visible);
  for (const listener of visibleListeners) listener();
}

/** Panel hiding uses native alpha, so document.visibilityState alone cannot stop live readers. */
export function onWindowVisible(listener: () => void): () => void {
  visibleListeners.add(listener);
  return () => void visibleListeners.delete(listener);
}

export function setReducedTransparency(reduce: boolean) {
  document.documentElement.dataset.reducedTransparency = String(reduce);
}
