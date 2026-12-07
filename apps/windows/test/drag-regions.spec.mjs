import assert from 'node:assert/strict';
import { publishDragRegions } from '../../desktop/src/native-host/drag-regions.ts';

const { test, afterEach, vi } = globalThis;
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  delete document.documentElement.dataset.window;
  delete document.documentElement.dataset.windowVisible;
});

async function measure(kind, selector, platform, viewport) {
  document.documentElement.dataset.window = kind;
  document.documentElement.dataset.windowVisible = 'false';
  vi.stubGlobal('__atdPlatform', platform);
  vi.stubGlobal('innerWidth', 320);
  vi.stubGlobal('visualViewport', viewport);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  const root = document.createElement('div');
  root.id = 'root';
  const header = document.createElement('header');
  header.className = selector;
  header.getBoundingClientRect = () => new DOMRect(0, 0, 320, 90);
  root.append(header);
  document.body.append(root);
  const bridge = { post: vi.fn(), on: () => () => {} };
  const stop = publishDragRegions(bridge, root);
  try {
    await Promise.resolve();
    const [event, snapshot] = bridge.post.mock.calls[0];
    assert.equal(event, 'window.dragRegions');
    assert.equal(snapshot.chrome, true);
    return (x, y) =>
      snapshot.rects.some((r) => x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height);
  } finally {
    stop();
  }
}

for (const [kind, selector] of [
  ['panel', 'service-starting'],
  ['panel', 'panel-header'],
  ['settings', 'settings-titlebar'],
  ['onboarding', 'window-loading'],
  ['view', 'view-window-header'],
  ['panel', 'diagnostics-error-header'],
]) {
  test(`Windows ${kind} ${selector} leaves the native buttons out of the drag region`, async () => {
    const hit = await measure(kind, selector, 'win32');
    assert.equal(hit(300, 20), false);
    assert.equal(hit(182, 51), false);
    assert.equal(hit(181, 20), true);
    assert.equal(hit(300, 52), true);
  });
}
test('zoomed and shifted visible viewport keeps the same physical caption exclusion', async () => {
  const viewport = Object.assign(new EventTarget(), {
    scale: 2,
    width: 160,
    offsetLeft: 42,
    offsetTop: 8,
  });
  const hit = await measure('panel', 'window-loading', 'win32', viewport);
  assert.equal(hit(201, 33), false);
  assert.equal(hit(132, 20), true);
  assert.equal(hit(201, 34), true);
});
test('Darwin uses the full drag header', async () => {
  const hit = await measure('panel', 'diagnostics-error-header', 'darwin');
  assert.equal(hit(300, 20), true);
});
