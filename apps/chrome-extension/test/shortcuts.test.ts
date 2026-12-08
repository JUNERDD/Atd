import assert from 'node:assert/strict';
import test from 'node:test';
import { moveShortcuts, movesHud, replyKeys, replyShortcut } from '../src/content/hud/shortcuts.ts';
import { createPlatformPolicy, extensionEnvironment } from '../src/platform.ts';

function key(key: string, options: Partial<KeyboardEvent> = {}) {
  return {
    key,
    isComposing: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    shiftKey: false,
    getModifierState: () => false,
    ...options,
  };
}

test('Windows labels and handlers use Ctrl, and never consume the Windows shortcut', () => {
  assert.deepEqual(replyKeys(true).copy, { label: 'Ctrl+C', aria: 'Control+C' });
  assert.equal(replyShortcut(key('ArrowLeft', { ctrlKey: true }), true), 'previous');
  assert.equal(replyShortcut(key(']', { ctrlKey: true }), true), 'next');
  assert.equal(replyShortcut(key('C', { ctrlKey: true }), true), 'copy');
  assert.equal(replyShortcut(key('c', { metaKey: true }), true), null);
  assert.equal(replyShortcut(key('c', { ctrlKey: true, metaKey: true }), true), null);
  assert.equal(replyShortcut(key('Escape'), true), 'dismiss');
  assert.equal(replyShortcut(key('Escape', { ctrlKey: true }), true), null);
  assert.equal(replyShortcut(key('c', { ctrlKey: true, isComposing: true }), true), null);
});

test('HUD move requires Ctrl+Alt+Shift on Windows and Ctrl+Alt+Command on macOS', () => {
  const chord = { ctrlKey: true, altKey: true };
  const win = key('ArrowUp', { ...chord, shiftKey: true });
  const mac = key('ArrowUp', { ...chord, metaKey: true });
  assert.equal(movesHud(win, true), true);
  assert.equal(movesHud(win, false), false);
  assert.equal(movesHud(mac, false), true);
  assert.equal(movesHud(mac, true), false);
  assert.equal(movesHud({ ...win, getModifierState: () => true }, true), false);
  assert.equal(movesHud({ ...win, isComposing: true }, true), false);
  assert.match(moveShortcuts(true), /Control\+Alt\+Shift\+ArrowUp/);
  assert.match(moveShortcuts(false), /Control\+Alt\+Meta\+ArrowUp/);
  assert.equal(replyShortcut(key('C', { metaKey: true }), false), 'copy');
});

test('Windows Edge selects edge://extensions and macOS keeps its settings presentation', () => {
  const winEdge = extensionEnvironment({ platform: 'Win32', userAgent: 'Chrome/125 Edg/125' });
  assert.deepEqual(winEdge, {
    os: 'windows',
    extensionsPage: 'edge://extensions',
  });
  const winChrome = extensionEnvironment({
    platform: 'Unknown',
    userAgent: 'Chrome/125',
    userAgentData: { platform: 'Windows' },
  });
  assert.deepEqual(winChrome, { os: 'windows', extensionsPage: 'chrome://extensions' });
  const macChrome = extensionEnvironment({ platform: 'MacIntel', userAgent: 'Chrome/125' });
  assert.deepEqual(macChrome, {
    os: 'macos',
    extensionsPage: 'chrome://extensions',
  });

  const edgePolicy = createPlatformPolicy(winEdge);
  assert.equal(edgePolicy.shortcutsPage, 'edge://extensions/shortcuts');
  assert.equal(edgePolicy.sitesEnabled, false);
  assert.equal(edgePolicy.fullTabOwnership, false);
  assert.equal(edgePolicy.selectedCaptureOnly, true);
  assert.equal(edgePolicy.useControlShortcuts, true);
  assert.equal(edgePolicy.supportsHudFollowUp, false);
  assert.equal(edgePolicy.supportsHudTakeOver, false);
  assert.deepEqual(edgePolicy.helloCapabilities, { selectedCapture: 1 });
  assert.equal(edgePolicy.copy.shortcutsFooter, 'shortcuts.footerWindows');

  const macPolicy = createPlatformPolicy(macChrome);
  assert.equal(macPolicy.shortcutsPage, 'chrome://extensions/shortcuts');
  assert.equal(macPolicy.sitesEnabled, true);
  assert.equal(macPolicy.fullTabOwnership, true);
  assert.equal(macPolicy.selectedCaptureOnly, false);
  assert.equal(macPolicy.useControlShortcuts, false);
  assert.equal(macPolicy.supportsHudFollowUp, true);
  assert.equal(macPolicy.supportsHudTakeOver, true);
  assert.deepEqual(macPolicy.helloCapabilities, { scopedSiteAccess: true });
  assert.equal(macPolicy.copy.shortcutsFooter, 'shortcuts.footer');
});
