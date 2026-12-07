import assert from 'node:assert/strict';
import { NativeBridge, nativeBridgePlatform } from '../../desktop/src/native-bridge/client.ts';
import { nativeSettings } from '../../desktop/src/native-host/native-settings.ts';

const { afterEach, test, vi } = globalThis;

afterEach(() => {
  vi.unstubAllGlobals();
  delete window.aiNative;
});

test('WebView2 carries validated replies through the same delivery function', async () => {
  const postMessage = vi.fn();
  const webview = { postMessage };
  vi.stubGlobal('chrome', { webview });
  vi.stubGlobal('__atdPlatform', 'win32');

  const bridge = NativeBridge.connect();
  assert.ok(bridge);
  assert.equal(window.webkit, undefined);
  assert.equal(nativeBridgePlatform(), 'win32');
  assert.equal(postMessage.mock.contexts[0], webview);
  assert.deepEqual(postMessage.mock.calls[0], [
    { type: 'post', method: 'bridge.ready', params: {} },
  ]);

  const reply = bridge.call('window.setPinned', { pinned: true });
  assert.deepEqual(postMessage.mock.calls[1], [
    { type: 'call', id: 1, method: 'window.setPinned', params: { pinned: true } },
  ]);
  window.aiNative.deliver({ type: 'result', id: 1, value: { pinned: true } });
  assert.deepEqual(await reply, { pinned: true });

  const badReply = bridge.call('window.setPinned', { pinned: false });
  window.aiNative.deliver({ type: 'result', id: 2, value: { pinned: 'false' } });
  await assert.rejects(badReply);
});

test('WebKit sends and receives messages when it is the registered transport', () => {
  const mac = vi.fn();
  const windows = vi.fn();
  vi.stubGlobal('webkit', { messageHandlers: { aiNative: { postMessage: mac } } });
  vi.stubGlobal('chrome', { webview: { postMessage: windows } });
  assert.equal(nativeBridgePlatform(), 'darwin');

  const bridge = NativeBridge.connect();
  assert.ok(bridge);
  const active = vi.fn();
  bridge.on('window.active', active);
  window.aiNative.deliver({ type: 'event', event: 'window.active', payload: { active: true } });
  assert.deepEqual(active.mock.calls, [[{ active: true }]]);
  assert.deepEqual(mac.mock.calls, [[{ type: 'post', method: 'bridge.ready', params: {} }]]);
  assert.equal(windows.mock.calls.length, 0);
});

async function settingsStub() {
  const unsubscribe = () => {};
  const connection = { onConnected: () => unsubscribe, onInvalidate: () => unsubscribe };
  const call = vi.fn(async () => ({}));
  const post = vi.fn();
  const settings = nativeSettings(connection, { post, listen: () => unsubscribe }, { call });
  await settings.ready;
  return { call, post, settings: settings.bridge };
}

test.each(['system-microphone', 'system-language', 'system-startup'])(
  'Windows sends %s to the shell without broadcasting it to the app settings window',
  async (section) => {
    vi.stubGlobal('__atdPlatform', 'win32');
    const { call, post, settings } = await settingsStub();

    await settings.openSection(section);
    assert.deepEqual(call.mock.lastCall, ['settings.open', { commandId: null, section }]);
    assert.equal(post.mock.calls.length, 0);

    await settings.openSection('general');
    assert.deepEqual(call.mock.lastCall, [
      'settings.open',
      { commandId: null, section: 'general' },
    ]);
    assert.deepEqual(post.mock.lastCall, [{ type: 'openSection', section: 'general' }]);
  },
);

test('macOS keeps broadcasting section changes', async () => {
  const { call, post, settings } = await settingsStub();
  await settings.openSection('system-language');
  assert.deepEqual(post.mock.lastCall, [{ type: 'openSection', section: 'system-language' }]);
  assert.deepEqual(call.mock.lastCall, [
    'settings.open',
    { commandId: null, section: 'system-language' },
  ]);
});
