import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { ContentMessage } from '../src/messages/content.ts';
import type { SurfaceRun, TabView } from '../src/messages/views.ts';
import {
  createPlatformPolicy,
  extensionEnvironment,
  type PlatformPolicy,
} from '../src/platform.ts';
import {
  collectActs,
  findAct,
  installContentDom,
  installContentModuleHooks,
} from './content-dom-fixture.ts';

installContentModuleHooks();

const windowsPolicy = createPlatformPolicy(
  extensionEnvironment({ platform: 'Win32', userAgent: 'Chrome/150' }),
);
const macPolicy = createPlatformPolicy(
  extensionEnvironment({ platform: 'MacIntel', userAgent: 'Chrome/150' }),
);

function readyView(run: SurfaceRun | null = null): TabView {
  return {
    tabId: 1,
    connection: 'ready',
    paired: true,
    prefs: { language: 'en', glowEffects: true },
    run,
    earlier: [],
    busy: false,
    site: null,
    panel: 'sidePanel',
  };
}

function makeRun(overrides: Partial<SurfaceRun> = {}): SurfaceRun {
  return {
    taskId: 'task-1',
    runId: 'run-1',
    status: 'working',
    title: 'Summarize page',
    fromExtension: true,
    tabs: [1],
    requests: [],
    ...overrides,
  };
}

test('B25: Windows unselected non-reply text-only ask closes AskFlow immediately on accept without 20s stall', async () => {
  const { timers } = installContentDom();
  const { AskFlow } = await import('../src/content/ask/flow.ts');
  const sent: ContentMessage[] = [];
  let changes = 0;
  const flow = new AskFlow({
    send: (message) => sent.push(message),
    takeOwnInput: () => undefined,
    changed: () => {
      changes++;
    },
    policy: windowsPolicy,
  });
  flow.update(readyView());
  flow.open();
  assert.equal(flow.phase, 'compose');

  // Remove the page chip so this is an unselected non-reply text-only ask.
  flow.composer.context.includePage = false;
  flow.composer.field.value = 'Independent text-only prompt';
  findAct(flow.composer.node, 'send')!.click();

  assert.equal(flow.phase, 'sending');
  assert.equal(flow.sent, true);
  const ask = sent.find(
    (msg): msg is Extract<ContentMessage, { type: 'ask' }> => msg.type === 'ask',
  );
  assert.ok(ask);
  assert.equal(ask.includePage, false);
  assert.equal(ask.taskId, undefined);

  flow.status({
    type: 'ask.status',
    requestId: ask.requestId,
    state: 'accepted',
    taskId: 't1',
    runId: 'r1',
  });
  assert.equal(flow.phase, 'closed');
  assert.equal(flow.sent, false);
  assert.equal(flow.startingText, '');
  assert.equal(flow.composer.text, '');
  assert.equal(flow.composer.context.includePage, true);
  assert.equal(timers.length, 0);
  assert.ok(changes > 0);

  // Composer can reopen immediately instead of being blocked for 20 seconds.
  flow.open();
  assert.equal(flow.phase, 'compose');

  // Failed unselected text-only ask still reopens composer with draft intact.
  flow.composer.context.includePage = false;
  flow.composer.field.value = 'Retry me';
  findAct(flow.composer.node, 'send')!.click();
  const second = sent.at(-1) as Extract<ContentMessage, { type: 'ask' }>;
  flow.status({
    type: 'ask.status',
    requestId: second.requestId,
    state: 'failed',
    reason: 'failed',
  });
  assert.equal(flow.phase, 'compose');
  assert.equal(flow.composer.text, 'Retry me');
});

test('B25: Windows replies, Windows page asks, and macOS text-only asks still enter starting until view.run arrives', async () => {
  const { timers } = installContentDom();
  const { AskFlow } = await import('../src/content/ask/flow.ts');

  for (const scenario of [
    {
      name: 'windows-reply',
      policy: windowsPolicy,
      includePage: false,
      reply: { taskId: 'task-1', runId: 'run-0', label: 'Prior' },
    },
    { name: 'windows-page', policy: windowsPolicy, includePage: true, reply: null },
    { name: 'macos-text-only', policy: macPolicy, includePage: false, reply: null },
  ]) {
    timers.length = 0;
    const sent: ContentMessage[] = [];
    const flow = new AskFlow({
      send: (message) => sent.push(message),
      takeOwnInput: () => undefined,
      changed: () => {},
      policy: scenario.policy,
    });
    const prior = scenario.reply ? makeRun({ runId: 'run-0', status: 'done' }) : null;
    flow.update(readyView(prior));
    flow.open(scenario.reply);
    flow.composer.context.includePage = scenario.includePage;
    flow.composer.field.value = 'Keep waiting';
    findAct(flow.composer.node, 'send')!.click();
    const ask = sent[0] as Extract<ContentMessage, { type: 'ask' }>;
    flow.status({
      type: 'ask.status',
      requestId: ask.requestId,
      state: 'accepted',
      taskId: 'task-1',
      runId: 'run-2',
    });
    assert.equal(flow.phase, 'starting', scenario.name);
    assert.equal(timers.length, 1, scenario.name);

    flow.update(readyView(makeRun({ runId: 'run-2', status: 'working' })));
    assert.equal(flow.phase, 'closed', scenario.name);
  }
});

test('B26: Windows HUD hides unsupported Take over, Hand back, and Save as automation while macOS keeps them', async () => {
  installContentDom();
  const { runNode } = await import('../src/content/hud/states.ts');
  const { WritingReply } = await import('../src/content/hud/reply.ts');

  const renderFor = (policy: PlatformPolicy, run: SurfaceRun, status = run.status) =>
    runNode({
      run,
      status,
      reachable: true,
      ready: true,
      effects: true,
      late: false,
      followUp: 'none',
      answering: false,
      covered: false,
      copied: false,
      turns: [run],
      page: 0,
      writing: new WritingReply(),
      policy,
      intent: () => {},
    });

  const workingWin = collectActs(renderFor(windowsPolicy, makeRun({ status: 'working' })).node);
  assert.ok(workingWin.includes('stop'));
  assert.equal(workingWin.includes('takeOver'), false);

  const workingMac = collectActs(renderFor(macPolicy, makeRun({ status: 'working' })).node);
  assert.ok(workingMac.includes('stop'));
  assert.ok(workingMac.includes('takeOver'));

  const heldWin = collectActs(renderFor(windowsPolicy, makeRun({ status: 'held' })).node);
  assert.equal(heldWin.includes('handBack'), false);
  const heldMac = collectActs(renderFor(macPolicy, makeRun({ status: 'held' })).node);
  assert.ok(heldMac.includes('handBack'));

  const doneRowWin = collectActs(renderFor(windowsPolicy, makeRun({ status: 'done' })).node);
  assert.ok(doneRowWin.includes('open'));
  assert.ok(doneRowWin.includes('dismiss'));
  assert.equal(doneRowWin.includes('save'), false);

  const doneRowMac = collectActs(renderFor(macPolicy, makeRun({ status: 'done' })).node);
  assert.ok(doneRowMac.includes('save'));

  const replyRun = makeRun({
    status: 'done',
    result: { text: 'Answer body', clipped: false, blocks: [] },
  });
  const replyCardWin = collectActs(renderFor(windowsPolicy, replyRun).node);
  assert.ok(replyCardWin.includes('copy'));
  assert.ok(replyCardWin.includes('open'));
  assert.ok(replyCardWin.includes('reply'));
  assert.equal(replyCardWin.includes('save'), false);

  const replyCardMac = collectActs(renderFor(macPolicy, replyRun).node);
  assert.ok(replyCardMac.includes('save'));

  // Hud controller also guards unsupported intents and clears working glow immediately on B25 accept.
  const { Hud } = await import('../src/content/hud/hud.ts');
  const sent: ContentMessage[] = [];
  const hud = new Hud({
    send: (message) => sent.push(message),
    takeOwnInput: () => undefined,
    changed: () => {},
    policy: windowsPolicy,
  });
  const act = (hud as unknown as { act(run: SurfaceRun, intent: unknown): void }).act.bind(hud);
  act(makeRun({ status: 'working' }), { kind: 'takeOver' });
  act(makeRun({ status: 'held' }), { kind: 'handBack' });
  act(makeRun({ status: 'done' }), { kind: 'saveAutomation' });
  assert.deepEqual(sent, []);

  hud.update(readyView());
  hud.openAsk();
  hud.ask.composer.context.includePage = false;
  hud.ask.composer.field.value = 'No page glow';
  findAct(hud.ask.composer.node, 'send')!.click();
  assert.equal(hud.glowMode(), 'working');
  const ask = sent.find(
    (msg): msg is Extract<ContentMessage, { type: 'ask' }> => msg.type === 'ask',
  )!;
  hud.ask.status({
    type: 'ask.status',
    requestId: ask.requestId,
    state: 'accepted',
    taskId: 't2',
    runId: 'r2',
  });
  assert.equal(hud.glowMode(), 'off');
});

test('B28: panel and options documents keep data-platform="macos" for desktop kit typography on all OSes', () => {
  for (const rel of ['../src/panel/index.html', '../src/options/index.html']) {
    const html = readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
    assert.match(html, /<html\b[^>]*\bdata-platform="macos"/, rel);
  }
  for (const rel of ['../src/panel/main.tsx', '../src/options/main.tsx']) {
    const tsx = readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
    assert.match(tsx, /dataset\.platform\s*=\s*'macos'/, rel);
    assert.match(tsx, /dataset\.os\s*=\s*policy\.os/, rel);
    assert.doesNotMatch(tsx, /dataset\.platform\s*=\s*policy\.os/, rel);
  }
});
