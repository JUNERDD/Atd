import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { event } from './chrome-fixture-port.ts';
import {
  browser,
  browserDocument,
  nonce,
  url,
  restricted,
  contentFile,
  windowsPolicy,
  Surfaces,
  handlePanelIntent,
  handleOptionsIntent,
  handleShellFrame,
  ChunkJoiner,
  decodeShellMessage,
  panelView,
  optionsView,
  projectRuns,
  tabView,
  pageOf,
  siteOf,
} from './panel-page-fixture.ts';

test('an initialized page attaches by its selected nonce through the real panel Ask handler', async () => {
  const chrome = browser({ initialized: true });
  chrome.ask(true, { url, document: nonce });
  await setImmediate();
  assert.equal(chrome.outgoing[0].url, url);
  assert.equal(chrome.outgoing[0].title, 'fixture');
  assert.deepEqual(chrome.scripting, []);
});

test('a missing listener is initialized only after explicit confirmation of the browser document', async () => {
  const chrome = browser();
  const stale = chrome.ask(true);
  await setImmediate();
  assert.equal(stale[0].reason, 'pageChanged');
  assert.deepEqual(chrome.outgoing, []);
  assert.deepEqual(chrome.scripting, []);

  const candidate = await chrome.prepare();
  assert.equal(candidate.state, 'confirm');
  assert.deepEqual(chrome.scripting, [{ target: { tabId: 3, frameIds: [0] } }]);
  const ready = await chrome.prepare(candidate.ticket);
  assert.equal(ready.state, 'attached');
  assert.deepEqual(ready.selection, { url, document: nonce });
  assert.deepEqual(
    chrome.scripting.filter(({ files }) => files !== undefined),
    [{ target: { tabId: 3, documentIds: [browserDocument] }, files: [contentFile] }],
  );
  assert.deepEqual(chrome.outgoing, []);
  chrome.ask(true, ready.selection);
  await setImmediate();
  assert.equal(chrome.outgoing[0].url, url);
});

test('restricted pages refuse selection without scripting and still support a text-only Ask', async () => {
  const chrome = browser({ href: restricted });
  assert.equal((await chrome.prepare()).state, 'unavailable');
  assert.deepEqual(chrome.scripting, []);
  chrome.ask(false);
  await setImmediate();
  assert.equal(chrome.outgoing[0].t, 'ask');
  assert.equal(chrome.outgoing[0].url, '');
  assert.equal(chrome.outgoing[0].title, '');
  assert.equal(chrome.outgoing[0].tabId, 0);
  assert.equal(chrome.outgoing[0].ownInput, undefined);
});

for (const change of ['reload', 're-pair', 'background', 'unfocus'] as const) {
  test(`confirmation refuses a changed document or approval after ${change}`, async () => {
    const chrome = browser();
    const candidate = await chrome.prepare();
    assert.equal(candidate.state, 'confirm');
    if (change === 're-pair') {
      chrome.unpair();
      chrome.pair('replacement-fixture-secret');
    } else chrome[change]();
    assert.equal((await chrome.prepare(candidate.ticket)).state, 'unavailable');
    assert.equal(
      chrome.scripting.some(({ files }) => files !== undefined),
      false,
    );
    assert.deepEqual(chrome.outgoing, []);
  });
}

test('Windows ignores durable site access while applying welcome and live language and glow preferences', () => {
  const chrome = browser();
  const { deps } = chrome;
  const dependencies = {
    ...deps,
    channel: { resetBackoff: () => {} },
    translator: { replayCaptureReceipts: () => {} },
    diagnostics: { setPaired: () => {} },
    selfReload: { welcomed: async () => {} },
  };
  const shell = (frame: object) => {
    const decoded = decodeShellMessage({ v: 1, ...frame }, new ChunkJoiner());
    assert.ok(decoded);
    handleShellFrame(dependencies, decoded);
  };
  shell({
    t: 'welcome',
    installationId: 'fixture',
    appVersion: 'fixture',
    paired: true,
    hostState: 'ready',
    sites: ['https://fixture.invalid'],
    prefs: { language: 'en', glowEffects: false },
  });
  assert.deepEqual(panelView(deps.store.state, 'Chrome', undefined, windowsPolicy).prefs, {
    language: 'en',
    glowEffects: false,
  });
  shell({ t: 'prefs', language: 'zh-CN', glowEffects: false });
  assert.deepEqual(panelView(deps.store.state, 'Chrome', undefined, windowsPolicy).prefs, {
    language: 'zh-CN',
    glowEffects: false,
  });
  const tab = tabView(
    deps.store.state,
    3,
    url,
    { linked: [], hidden: new Set() },
    null,
    windowsPolicy,
  );
  assert.deepEqual(tab.prefs, { language: 'zh-CN', glowEffects: false });
  assert.equal(tab.site, null);
  shell({ t: 'sites', origins: ['https://fixture.invalid'] });
  const permission = { type: 'site.set', origin: 'https://fixture.invalid', allowed: true };
  handlePanelIntent(deps, permission, () => true);
  handleOptionsIntent(deps, permission);
  assert.deepEqual(chrome.outgoing, []);
  assert.deepEqual(optionsView(deps.store.state, 'Chrome', null).sites, []);
  assert.equal(
    siteOf(
      panelView(deps.store.state, 'Chrome', undefined, windowsPolicy),
      pageOf({ id: 3, url }),
      windowsPolicy,
    ),
    null,
  );

  deps.store.update({
    runs: [
      {
        requests: [
          { requestId: 'site', kind: 'confirmation', access: { persistence: 'saved' } },
          { requestId: 'document', kind: 'confirmation' },
        ],
      },
    ],
  });
  assert.deepEqual(
    projectRuns(deps.store.state, windowsPolicy)[0].requests.map(
      ({ requestId }: { requestId: string }) => requestId,
    ),
    ['document'],
  );
});

test('an unsubmitted attachment from a previous authorization cannot cross reconnection', async () => {
  const chrome = browser({ initialized: true });
  const old = chrome.deps.store.pageAuthorization();
  chrome.deps.store.update({ connection: 'serviceUnavailable' });
  assert.equal(chrome.deps.store.pageAuthorization(), undefined);
  chrome.deps.store.update({ connection: 'ready' });
  assert.notEqual(chrome.deps.store.pageAuthorization(), old);
  const draft = { url, document: nonce };
  const stale = chrome.ask(true, draft, old);
  await setImmediate();
  assert.equal(stale[0].reason, 'pageChanged');
  assert.deepEqual(chrome.outgoing, []);
  chrome.ask(true, draft);
  await setImmediate();
  assert.equal(chrome.outgoing[0].url, url);
});

for (const move of ['background', 'unfocus'] as const) {
  test(`an Ask refuses a page when the user switches during its nonce read (${move})`, async () => {
    const chrome = browser({ initialized: true });
    const entered = Promise.withResolvers<void>();
    const exit = Promise.withResolvers<void>();
    chrome.beforeDocument(async () => {
      entered.resolve();
      await exit.promise;
    });
    const answer = chrome.ask(true, { url, document: nonce });
    await entered.promise;
    chrome[move]();
    exit.resolve();
    await setImmediate();
    assert.equal(answer[0].reason, 'pageChanged');
    assert.deepEqual(chrome.outgoing, []);
  });
}

test('Windows counts UTF-16 units and preserves the correlated tooLong status', async () => {
  const chrome = browser({ initialized: true });
  const answer = chrome.ask(false, undefined, undefined, '🙂'.repeat(50_001));
  await setImmediate();
  assert.equal(answer[0].reason, 'tooLong');
  assert.deepEqual(chrome.outgoing, []);
  const acceptedRange = chrome.ask(false, undefined, undefined, '🙂'.repeat(50_000));
  await setImmediate();
  assert.equal(chrome.outgoing[0].text.length, 100_000);
  handleShellFrame(chrome.deps, { t: 'ask.failed', requestId: 'ask', reason: 'tooLong' });
  assert.equal(acceptedRange[0].reason, 'tooLong');
});

test('an invalid oversized Ask answers only the extension panel port that sent it', () => {
  const chrome = browser({ initialized: true });
  const surfaces = new Surfaces(
    { panel: () => ({}) },
    { pageOpened: () => {}, panel: () => assert.fail('invalid Ask reached forwarding') },
    windowsPolicy,
  );
  function panel() {
    const messages: unknown[] = [];
    const onMessage = event();
    surfaces.accept({
      name: 'atd.panel',
      sender: { id: 'fixture-extension', url: 'chrome-extension://fixture-extension/panel' },
      onMessage,
      onDisconnect: event(),
      postMessage: (message: unknown) => messages.push(message),
      disconnect: () => assert.fail('fixture panel disconnected'),
    });
    return { messages, onMessage };
  }
  const original = panel();
  const other = panel();
  original.onMessage.emit({
    type: 'ask',
    tabId: 3,
    requestId: 'oversize',
    includePage: false,
    text: 'x'.repeat(100_001),
  });
  assert.deepEqual(original.messages, [
    { type: 'ask.status', state: 'failed', requestId: 'oversize', reason: 'tooLong' },
  ]);
  assert.deepEqual(other.messages, []);
  assert.deepEqual(chrome.outgoing, []);
});
