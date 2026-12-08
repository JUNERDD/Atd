import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { fixture, windowsPolicy } from './windows-page-fixture.ts';

function run(runId: string, status = 'working', text?: string, requests: unknown[] = []) {
  return {
    taskId: 'task',
    runId,
    status,
    title: 'Fixture Ask',
    fromExtension: true,
    tabs: status === 'working' ? [7] : [],
    requests,
    ...(text === undefined ? {} : { result: { text, clipped: false } }),
  };
}

function latest(port: ReturnType<Awaited<ReturnType<typeof fixture>>['content']>) {
  return port.messages.findLast((message) => message.type === 'state')?.view.run;
}

test('a page Ask shows its terminal and delayed answer only on its original HUD, and can continue by text', async () => {
  const f = await fixture();
  const original = f.content();
  await f.open();
  f.route({ t: 'runs', runs: [run('approved')] });
  await setImmediate();
  assert.equal(latest(original)?.status, 'working');

  f.route({ t: 'runs', runs: [run('approved', 'done')] });
  await setImmediate();
  assert.equal(f.owned.get(7), undefined);
  assert.equal(f.links.selected('approved', 7), undefined);
  assert.equal(latest(original)?.status, 'done');
  assert.equal(latest(original)?.result, undefined);

  f.route({ t: 'runs', runs: [run('approved', 'done', 'Late selected-page answer')] });
  await setImmediate();
  assert.equal(latest(original)?.result.text, 'Late selected-page answer');

  original.send({
    type: 'ask',
    requestId: 'continued',
    taskId: 'task',
    text: 'Follow up',
    includePage: false,
  });
  await setImmediate();
  const sent = f.frames.find((frame) => frame.requestId === 'continued');
  assert.equal(sent?.t, 'ask');
  assert.equal(sent.taskId, 'task');
  assert.equal(sent.tabId, 0);
  assert.equal(sent.url, '');
  f.accept('continued', 'next');
  f.route({
    t: 'runs',
    runs: [run('next', 'done', 'Same-task follow-up'), run('approved', 'done')],
  });
  await setImmediate();
  assert.equal(latest(original)?.result.text, 'Same-task follow-up');
  f.hand('next');
  await setImmediate();
  assert.equal(f.owned.get(7), undefined);
  assert.equal(f.links.selected('next', 7), undefined);

  f.navigate(false);
  const nextDocument = f.content();
  f.route({ t: 'runs', runs: [run('next', 'done', 'After same-URL replacement')] });
  await setImmediate();
  assert.equal(latest(nextDocument), null);
  assert.doesNotMatch(
    JSON.stringify(nextDocument.messages),
    /After same-URL replacement|Same-task follow-up/,
  );
  assert.doesNotMatch(JSON.stringify(original.messages), /After same-URL replacement/);
});

test('ordinary unselected text goes to Atd and cannot create a page HUD', async () => {
  const f = await fixture();
  const content = f.content();
  content.send({
    type: 'ask',
    requestId: 'text-only',
    text: 'Independent text',
    includePage: false,
  });
  await setImmediate();
  assert.equal(f.frames.find((frame) => frame.requestId === 'text-only')?.tabId, 0);
  f.accept('text-only', 'text-run');
  f.route({ t: 'runs', runs: [run('text-run', 'done', 'Panel only')] });
  await setImmediate();
  assert.equal(latest(content), null);
  assert.doesNotMatch(JSON.stringify(content.messages), /Panel only/);
});

test('late HUD replies stay unavailable after focus loss, re-pairing, restart, port loss, or expiry', async (t) => {
  for (const change of ['focus', 'pairing', 'restart', 'content port', 'expiry'] as const) {
    const f = await fixture();
    const original = f.content();
    await f.open();
    f.route({ t: 'runs', runs: [run('approved', 'done')] });
    await setImmediate();
    assert.equal(latest(original)?.status, 'done');

    let target = f;
    let content = original;
    if (change === 'focus') f.unfocus();
    else if (change === 'pairing') {
      f.route({ t: 'unpaired' });
      f.route({ t: 'pair.state', state: 'paired', secret: 'fixture-repair' });
    } else if (change === 'restart') {
      target = await fixture(f.session);
      content = target.content();
    } else if (change === 'content port') {
      original.close();
      content = target.content();
    }
    const expired = Date.now() + 31 * 60_000;
    const clock = change === 'expiry' ? t.mock.method(Date, 'now', () => expired) : undefined;
    target.route({ t: 'runs', runs: [run('approved', 'done', 'Late revoked reply')] });
    await setImmediate();
    assert.equal(latest(content), null, change);
    assert.doesNotMatch(JSON.stringify(content.messages), /Late revoked reply/, change);
    clock?.mock.restore();
  }
});

test('Windows HUD authorizes Stop and request answers on unowned active and continued text-only runs', async () => {
  const f = await fixture();
  const original = f.content();
  await f.ask();
  f.accept();
  await setImmediate();
  assert.equal(f.owned.get(7), undefined);

  f.route({
    t: 'runs',
    runs: [
      run('approved', 'attention', undefined, [
        { kind: 'input', requestId: 'q1', revision: 1, title: 'Proceed?', options: ['Yes'] },
        {
          kind: 'confirmation',
          requestId: 'c-access',
          revision: 1,
          title: 'Allow site?',
          access: { origin: 'https://fixture.invalid', persistence: 'saved' },
        },
      ]),
    ],
  });
  await setImmediate();
  original.send({ type: 'run.stop', taskId: 'task', runId: 'approved' });
  original.send({
    type: 'request.answer',
    taskId: 'task',
    requestId: 'q1',
    revision: 1,
    answer: { answer: 'Yes' },
  });
  original.send({
    type: 'request.answer',
    taskId: 'task',
    requestId: 'c-access',
    revision: 1,
    answer: { decision: 'once' },
  });
  await setImmediate();
  assert.ok(
    f.frames.some(
      (frame) => frame.t === 'run.stop' && frame.taskId === 'task' && frame.runId === 'approved',
    ),
  );
  assert.ok(f.frames.some((frame) => frame.t === 'request.answer' && frame.requestId === 'q1'));
  assert.equal(
    f.frames.some((frame) => frame.t === 'request.answer' && frame.requestId === 'c-access'),
    false,
  );

  f.route({ t: 'runs', runs: [run('approved', 'done', 'First answer')] });
  await setImmediate();
  original.send({
    type: 'ask',
    requestId: 'continued',
    taskId: 'task',
    text: 'Follow up',
    includePage: false,
  });
  await setImmediate();
  f.accept('continued', 'next');
  f.route({ t: 'runs', runs: [run('next', 'working'), run('approved', 'done', 'First answer')] });
  await setImmediate();
  assert.equal(f.owned.get(7), undefined);

  original.send({ type: 'run.stop', taskId: 'task', runId: 'next' });
  original.send({ type: 'run.stop', taskId: 'task', runId: 'wrong-run' });
  await setImmediate();
  assert.ok(
    f.frames.some(
      (frame) => frame.t === 'run.stop' && frame.taskId === 'task' && frame.runId === 'next',
    ),
  );
  assert.equal(
    f.frames.some((frame) => frame.t === 'run.stop' && frame.runId === 'wrong-run'),
    false,
  );

  f.navigate(false);
  const nextDocument = f.content();
  nextDocument.send({ type: 'run.stop', taskId: 'task', runId: 'next' });
  await setImmediate();
  assert.equal(
    f.frames.filter((frame) => frame.t === 'run.stop' && frame.runId === 'next').length,
    1,
  );
});

test('Windows blocks unsupported hold/followUp by default and delivers followUp.failed to displayed tabs when enabled', async () => {
  const blocked = await fixture();
  const blockedPort = blocked.content();
  await blocked.ask();
  blocked.accept();
  await setImmediate();
  blocked.route({ t: 'runs', runs: [run('approved', 'working')] });
  await setImmediate();
  blockedPort.send({ type: 'run.hold', taskId: 'task', runId: 'approved', held: true });
  blockedPort.send({ type: 'run.followUp', taskId: 'task', kind: 'saveAutomation' });
  await setImmediate();
  assert.equal(
    blocked.frames.some((frame) => frame.t === 'run.hold' || frame.t === 'run.followUp'),
    false,
  );

  const enabled = await fixture({}, 'selected-pixels', {
    ...windowsPolicy,
    supportsHudTakeOver: true,
    supportsHudFollowUp: true,
  });
  const port = enabled.content();
  await enabled.ask();
  enabled.accept();
  await setImmediate();
  enabled.route({ t: 'runs', runs: [run('approved', 'working')] });
  await setImmediate();
  port.send({ type: 'run.hold', taskId: 'task', runId: 'approved', held: true });
  await setImmediate();
  assert.ok(
    enabled.frames.some(
      (frame) => frame.t === 'run.hold' && frame.runId === 'approved' && frame.held === true,
    ),
  );

  enabled.route({ t: 'runs', runs: [run('approved', 'done', 'Finished')] });
  await setImmediate();
  port.send({ type: 'run.followUp', taskId: 'task', kind: 'saveAutomation' });
  await setImmediate();
  assert.ok(enabled.frames.some((frame) => frame.t === 'run.followUp' && frame.taskId === 'task'));
  enabled.route({ t: 'error', code: 'failed', message: 'cannot save', ref: 'task' });
  await setImmediate();
  assert.ok(
    port.messages.some(
      (message) => message.type === 'followUp.failed' && message.taskId === 'task',
    ),
  );
});
