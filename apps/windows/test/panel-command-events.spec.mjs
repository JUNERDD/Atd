import {
  DEFAULT_LAYOUT_SETTING,
  DEFAULT_PANEL_BACKGROUND,
  DEFAULT_SHORTCUTS,
} from '../../../packages/agent-contracts/src/index.ts';
import { DEFAULT_SELECTION_TOOLBAR } from '../../desktop/src/client/settings-contract.ts';
import { NativeBridge } from '../../desktop/src/native-bridge/client.ts';
import { installNativeHost } from '../../desktop/src/native-host/index.ts';
import { fixtureCommands } from '../../desktop/tests/command-fixtures.ts';

const { afterEach, expect, test, vi } = globalThis;

const appState = {
  pinned: false,
  showInDock: false,
  openAtLogin: null,
  widgetsAvailable: false,
  panelPlacement: 'bottomRight',
};
const selection = {
  ok: true,
  text: 'selected text',
  capturedAt: '2026-01-01T00:00:00.000Z',
};
const settingsResponse = {
  initialized: true,
  revision: 1,
  settings: {
    language: 'en',
    appearance: null,
    glowEffects: true,
    resultMarkdown: true,
    panelBackground: DEFAULT_PANEL_BACKGROUND,
    theme: { source: 'builtin' },
    layout: DEFAULT_LAYOUT_SETTING,
    homeEmpty: null,
    summaryTitles: true,
    computerVisionModel: null,
    permissionTier: 'manual',
    shellAllowlist: [],
    shortcuts: DEFAULT_SHORTCUTS,
    selectionToolbar: DEFAULT_SELECTION_TOOLBAR,
    screenshotConfirmAction: 'attachAndCopy',
    screenshotConfirmInComposer: false,
    longScreenshotConfirmAction: 'card',
    commandTyping: true,
    commandTypingAnimation: true,
    viewInitiative: 'proactive',
    nextSteps: true,
    nextStepClick: 'fill',
    onboardingCompleted: true,
    onboardingProgress: null,
  },
};
const providers = {
  connections: [],
  defaultConnectionId: null,
  aliases: [],
  defaultAliasId: null,
  usageReports: {},
};
const json = (value, status = 200) => Response.json(value, { status });
const shortcut = (id) => ({ type: 'event', event: 'shortcut.command', payload: { id } });
const progress = (target) => ({
  type: 'event',
  event: 'commandProgress.action',
  payload: { target, action: 'cancel' },
});

afterEach(() => {
  window.dispatchEvent(new Event('pagehide'));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState({}, '', '/');
  delete window.desktop;
  delete window.aiNative;
});

function startPanel({ initial = [], holdCapture = false } = {}) {
  const catalog = Promise.withResolvers();
  const settings = Promise.withResolvers();
  const requests = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    'fetch',
    vi.fn((url) => {
      switch (new URL(url).pathname) {
        case '/v1/commands':
          return catalog.promise;
        case '/v1/settings':
          return settings.promise;
        case '/v1/providers':
          return Promise.resolve(json(providers));
        default:
          return Promise.resolve(json({}, 404));
      }
    }),
  );
  vi.stubGlobal('__atdPlatform', 'win32');
  vi.stubGlobal('chrome', {
    webview: {
      postMessage(message) {
        if (message.method === 'bridge.ready') {
          for (const event of initial) window.aiNative.deliver(event);
        }
        if (message.type !== 'call') return;
        // Each native request keeps the originating document's response endpoint.
        const { deliver } = window.aiNative;
        const reply = (value) => deliver({ type: 'result', id: message.id, value });
        requests.push({ ...message, reply });
        if (message.method === 'shortcuts.set' || (message.method === 'capture' && holdCapture))
          return;
        const values = {
          'app.startup': { onboardingShown: message.params.state === 'onboarding' },
          'app.state': appState,
          capture: selection,
        };
        queueMicrotask(() => reply(values[message.method] ?? {}));
      },
    },
  });
  const bridge = NativeBridge.connect({ surface: 'panel' });
  const { deliver } = window.aiNative;
  const [translate] = fixtureCommands();
  return {
    initialized: installNativeHost(bridge, 'panel'),
    loadCommands: () => catalog.resolve(json({ commands: [translate] })),
    loadSettings: () => settings.resolve(json(settingsResponse)),
    failSettings: () => settings.resolve(json({}, 503)),
    send: deliver,
    calls: (method) => requests.filter((request) => request.method === method),
  };
}

function acknowledgeShortcuts(request) {
  request.reply({
    results: request.params.registrations.map(({ id }) => ({ id, registered: true })),
  });
}

test('retains commands from bridge.ready through catalog, routes and first Panel mount', async () => {
  const panel = startPanel({
    initial: [shortcut('translate-shortcut'), shortcut('translate'), progress('waiting')],
  });
  await panel.initialized;
  panel.loadSettings();
  await vi.waitFor(() => expect(panel.calls('shortcuts.set')).toHaveLength(1));
  const [beforeCatalog] = panel.calls('shortcuts.set');
  expect(beforeCatalog.params.registrations.map(({ id }) => id)).not.toContain(
    'translate-shortcut',
  );
  expect(panel.calls('capture')).toHaveLength(0);

  panel.loadCommands();
  await vi.waitFor(() => expect(panel.calls('capture')).toHaveLength(1));
  acknowledgeShortcuts(beforeCatalog);
  await vi.waitFor(() => expect(panel.calls('shortcuts.set')).toHaveLength(2));
  expect(panel.calls('capture')).toHaveLength(1);

  const [, withCatalog] = panel.calls('shortcuts.set');
  expect(withCatalog.params.registrations.map(({ id }) => id)).toContain('translate-shortcut');
  acknowledgeShortcuts(withCatalog);
  await vi.waitFor(() => expect(panel.calls('capture')).toHaveLength(2));

  const launch = vi.fn();
  const action = vi.fn();
  const { agent } = window.desktop;
  const stopActions = agent.light.onAction(action);
  const stopLaunches = agent.onLaunch(launch);
  expect(action.mock.calls).toEqual([[progress('waiting').payload]]);
  expect(launch.mock.calls.map(([value]) => value.prepared.shortcutId)).toEqual([
    undefined,
    'translate-shortcut',
  ]);
  expect(launch.mock.calls.map(([value]) => value.prepared.command.id)).toEqual([
    'translate',
    'translate',
  ]);
  stopActions();
  stopLaunches();
});

test('direct commands stay usable without a registration provider', async () => {
  const panel = startPanel({
    initial: [shortcut('translate-shortcut'), shortcut('translate')],
  });
  panel.failSettings();
  panel.loadCommands();
  await panel.initialized;

  const launch = vi.fn();
  window.desktop.agent.onLaunch(launch);
  await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
  expect(launch.mock.calls[0][0].prepared.shortcutId).toBeUndefined();
  expect(panel.calls('shortcuts.set')).toHaveLength(0);
  expect(panel.calls('capture')).toHaveLength(1);
});

test('resubscription receives only new actions and launches prepared while detached', async () => {
  const panel = startPanel({ holdCapture: true });
  panel.failSettings();
  panel.loadCommands();
  await panel.initialized;
  const { agent } = window.desktop;
  const firstLaunch = vi.fn();
  const firstAction = vi.fn();
  const stopLaunch = agent.onLaunch(firstLaunch);
  const stopAction = agent.light.onAction(firstAction);
  const stopDuplicate = agent.light.onAction(firstAction);
  panel.send(progress('first'));
  expect(firstAction.mock.calls).toEqual([[progress('first').payload]]);
  panel.send(shortcut('translate'));
  await vi.waitFor(() => expect(panel.calls('capture')).toHaveLength(1));

  stopLaunch();
  stopDuplicate();
  panel.send(progress('detached'));
  panel.calls('capture')[0].reply(selection);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(firstLaunch).not.toHaveBeenCalled();
  const secondLaunch = vi.fn();
  const secondAction = vi.fn();
  const stopSecondLaunch = agent.onLaunch(secondLaunch);
  const stopSecondAction = agent.light.onAction(secondAction);
  expect(secondLaunch).toHaveBeenCalledTimes(1);
  expect(firstAction).toHaveBeenCalledTimes(1);
  expect(secondAction.mock.calls).toEqual([[progress('detached').payload]]);

  stopSecondLaunch();
  stopSecondAction();
  const stopThirdAction = agent.light.onAction(firstAction);
  stopAction();
  panel.send(progress('third'));
  expect(firstAction.mock.calls[1]).toEqual([progress('third').payload]);
  stopThirdAction();
  const third = vi.fn();
  agent.onLaunch(third);
  agent.light.onAction(third);
  expect(third).not.toHaveBeenCalled();
});

test.each(['pagehide', 'replacement'])(
  '%s drops old commands, actions and in-flight preparation',
  async (leave) => {
    const panel = startPanel({ holdCapture: true });
    panel.failSettings();
    panel.loadCommands();
    await panel.initialized;
    const { agent: oldAgent } = window.desktop;
    panel.send(shortcut('translate'));
    panel.send(shortcut('translate'));
    panel.send(shortcut('translate-shortcut'));
    panel.send(progress('old'));
    await vi.waitFor(() => expect(panel.calls('capture')).toHaveLength(2));
    // One prepared launch is already pending; the other returns after leaving.
    panel.calls('capture')[0].reply(selection);
    await new Promise((resolve) => setTimeout(resolve, 0));

    if (leave === 'pagehide') window.dispatchEvent(new Event('pagehide'));
    const replacement = startPanel();
    replacement.failSettings();
    replacement.loadCommands();
    panel.calls('capture')[1].reply(selection);
    panel.send(progress('late from old document'));
    panel.send(shortcut('translate'));
    await replacement.initialized;

    const old = vi.fn();
    oldAgent.onLaunch(old);
    oldAgent.light.onAction(old);
    const launch = vi.fn();
    const action = vi.fn();
    window.desktop.agent.onLaunch(launch);
    window.desktop.agent.light.onAction(action);
    expect(old).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
    expect(action).not.toHaveBeenCalled();
    expect(panel.calls('capture')).toHaveLength(2);

    replacement.send(shortcut('translate'));
    replacement.send(progress('replacement'));
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    expect(action.mock.calls).toEqual([[progress('replacement').payload]]);
  },
);

test('bounds the queues and keeps the first pending actions', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const initial = Array.from({ length: 33 }, (_, index) => [
    shortcut('translate'),
    progress(`target-${index}`),
  ]).flat();
  const panel = startPanel({ initial });
  panel.failSettings();
  panel.loadCommands();
  await panel.initialized;
  await vi.waitFor(() => expect(panel.calls('capture')).toHaveLength(32));

  // With all 32 prepared launches held, a further command can prepare but its launch is refused.
  panel.send(shortcut('translate'));
  await vi.waitFor(() => expect(panel.calls('capture')).toHaveLength(33));
  await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(3));
  const launch = vi.fn();
  const action = vi.fn();
  window.desktop.agent.onLaunch(launch);
  window.desktop.agent.light.onAction(action);
  expect(launch).toHaveBeenCalledTimes(32);
  expect(action.mock.calls.map(([value]) => value.target)).toEqual(
    Array.from({ length: 32 }, (_, index) => `target-${index}`),
  );
});

test.each(['darwin', 'settings', 'onboarding', 'view?taskId=synthetic'])(
  '%s keeps direct delivery semantics outside the Windows Panel',
  (surface) => {
    const postMessage = () => {
      window.aiNative.deliver(shortcut('early'));
      window.aiNative.deliver(progress('early'));
    };
    if (surface === 'darwin') {
      vi.stubGlobal('webkit', { messageHandlers: { aiNative: { postMessage } } });
    } else {
      window.history.replaceState({}, '', `#${surface}`);
      vi.stubGlobal('__atdPlatform', 'win32');
      vi.stubGlobal('chrome', { webview: { postMessage } });
    }
    const bridge = NativeBridge.connect({
      surface: surface === 'darwin' ? 'panel' : surface.split('?')[0],
    });
    const launch = vi.fn();
    const action = vi.fn();
    bridge.on('shortcut.command', launch);
    bridge.on('commandProgress.action', action);
    expect(launch).not.toHaveBeenCalled();
    expect(action).not.toHaveBeenCalled();
    window.aiNative.deliver(shortcut('live'));
    window.aiNative.deliver(progress('live'));
    expect(launch.mock.calls).toEqual([[shortcut('live').payload]]);
    expect(action.mock.calls).toEqual([[progress('live').payload]]);
  },
);
