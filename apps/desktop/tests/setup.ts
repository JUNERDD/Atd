import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';
import '../src/i18n';
import { queryClient } from '../src/lib/query-client';

// Async view updates share CPU with the workspace's build and service checks.
configure({ asyncUtilTimeout: 5_000 });

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, '', '/');
  delete window.desktop;
  // Each case installs its own bridge; nothing it cached may answer the next case.
  queryClient.clear();
});

afterEach(cleanup);

// jsdom has no layout engine; geometry and ScrollArea behavior are checked in the macOS app.
// CodeMirror (the composer editor) measures text through Range geometry; the quick panel and
// cmdk scroll the active option into view.
Range.prototype.getBoundingClientRect = () => new DOMRect();
Range.prototype.getClientRects = () => document.createElement('span').getClientRects();
Element.prototype.scrollIntoView = () => {};
globalThis.ResizeObserver = class implements ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
};
// Virtualized lists (TanStack Virtual) mount the rows that fit their scroll viewport's client size,
// which jsdom reports as 0; scroll area viewports take the window's size so their rows render.
for (const [property, size] of [
  ['clientHeight', () => window.innerHeight],
  ['clientWidth', () => window.innerWidth],
] as const) {
  Object.defineProperty(HTMLElement.prototype, property, {
    configurable: true,
    get(this: HTMLElement) {
      return this.dataset.slot === 'scroll-area-viewport' ? size() : 0;
    },
  });
}
// Nothing ever scrolls into view without layout: lazily loaded images keep their placeholder.
globalThis.IntersectionObserver = class implements IntersectionObserver {
  readonly root = null;
  readonly rootMargin = '0px';
  readonly scrollMargin = '0px';
  readonly thresholds = [0];
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
};

window.matchMedia = (media) => ({
  media,
  matches: window.innerWidth >= Number(media.match(/min-width: (\d+)px/)?.[1] ?? 0),
  onchange: null,
  addListener: () => {},
  removeListener: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => true,
});

// NumberFlow draws its digits in a shadow root that jsdom neither lays out nor animates; tests
// read the text it shows, which `usageText` writes from the same parts.
vi.mock('@number-flow/react', async () => {
  const { usageText } = await import('../src/features/providers/provider-usage-format');
  return { default: usageText };
});
