import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { documentA, documentB, fixture, requestId, url } from './windows-page-fixture.ts';

test('a Windows Ask only hands its exact accepted request and current top-level document', async () => {
  const f = await fixture();
  await f.ask();
  f.hand();
  f.accept('unrelated-request');
  f.hand('wrong-run');
  f.operation('1'.repeat(64));
  await setImmediate();
  assert.equal(f.owned.get(7), undefined);
  assert.deepEqual(f.ops, []);
  assert.deepEqual(f.answers, []);

  f.accept();
  f.hand();
  await setImmediate();
  assert.equal(f.answers[0].state, 'accepted');
  assert.equal(f.owned.get(7).selection.requestId, requestId);
  assert.equal(f.frames.find((frame) => frame.t === 'ask').title, 'Selected document only');
  assert.equal(f.frames.find((frame) => frame.t === 'tab.state').title, 'Selected document only');
  const conn = '2'.repeat(64);
  f.operation(conn);
  await setImmediate();
  assert.equal(f.ops.filter((method) => method === 'Page.captureScreenshot').length, 1);
  assert.match(
    f.frames.find((frame) => frame.t === 'cdp' && frame.conn === conn).msg,
    /selected-pixels/,
  );
});

test('same-URL reload refuses the first operation even before the tab navigation event', async () => {
  const f = await fixture();
  await f.open();
  f.navigate(false);
  f.operation('3'.repeat(64));
  await setImmediate();
  assert.deepEqual(f.ops, []);
  assert.doesNotMatch(JSON.stringify(f.frames), /selected-pixels/);
  await f.ask('stale-page-at-send');
  assert.equal(f.answers.at(-1).state, 'failed');
  await f.ask('reselected', documentB);
  f.accept('reselected', 'new-run');
  f.hand('new-run');
  await setImmediate();
  assert.equal(f.owned.get(7).selection.document, documentB);
  assert.equal(f.owned.get(7).runId, 'new-run');
});

test('navigation invalidates a waiting Ask, and a popup never enters ownership or reports metadata', async () => {
  const f = await fixture();
  await f.ask();
  f.navigate(true);
  f.accept();
  f.hand();
  await setImmediate();
  assert.equal(f.answers.at(-1).state, 'failed');
  assert.equal(f.owned.get(7), undefined);

  await f.ask('fresh', documentB);
  f.accept('fresh', 'fresh-run');
  f.hand('fresh-run');
  await setImmediate();
  f.onCreated.emit(f.popup);
  await f.ownership.adoptOpened(f.popup);
  await setImmediate();
  assert.equal(f.owned.get(8), undefined);
  assert.doesNotMatch(JSON.stringify(f.frames), /Private popup|private\.invalid/);
});

test('a restarted worker cannot consume a pending Ask or reuse an old tab selection', async () => {
  const before = await fixture();
  await before.open();
  await before.ask('still-pending');
  const after = await fixture(before.session);
  after.accept('still-pending', 'new');
  after.hand('new');
  after.hand();
  after.operation('4'.repeat(64));
  await setImmediate();
  assert.equal(after.owned.get(7), undefined);
  assert.deepEqual(after.ops, []);
  assert.deepEqual(after.answers, []);
  assert.equal(
    after.frames.some((frame) => frame.t === 'tab.handed' || frame.t === 'tab.state'),
    false,
  );
});

test('revocation, transfer, focus changes and expiry prevent delivery of an in-flight scroll', async (t) => {
  for (const ending of ['unpair', 'transfer', 'focus', 'deadline'] as const) {
    const f = await fixture();
    await f.open();
    const dispatch = Promise.withResolvers<void>();
    const result = Promise.withResolvers<{ scroll: string }>();
    f.delayScroll(() => {
      dispatch.resolve();
      return result.promise;
    });
    const conn = '5'.repeat(64);
    const deadline = Date.now() + 2500;
    f.operation(conn, 'Atd.scrollSelected', {
      document: documentA,
      direction: 'down',
      deadline,
    });
    await dispatch.promise;
    if (ending === 'unpair') f.route({ t: 'unpaired' });
    if (ending === 'transfer') {
      await f.ask('transfer');
      f.accept('transfer', 'new');
      f.hand('new');
    }
    if (ending === 'focus') f.loseFocus();
    const clock =
      ending === 'deadline' ? t.mock.method(Date, 'now', () => deadline + 1) : undefined;
    result.resolve({ scroll: 'moved' });
    await setImmediate();
    assert.doesNotMatch(JSON.stringify(f.frames), /moved/);
    assert.equal(
      f.frames.some((frame) => frame.t === 'cdp.settled' && frame.conn === conn),
      true,
    );
    clock?.mock.restore();
    if (ending === 'unpair') assert.equal(f.owned.get(7), undefined);
    if (ending === 'transfer') assert.equal(f.owned.get(7).runId, 'new');
  }
});

for (const phase of ['tab', 'document'] as const) {
  test(`an Ask paused on the ${phase} read cannot cross an unpair and re-pair`, async () => {
    const f = await fixture();
    f.route({ t: 'pair.state', state: 'paired', secret: 'first-fixture-pairing' });
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    f.delayRead(async (read) => {
      if (read === phase) {
        started.resolve();
        await resume.promise;
      }
    });
    const old = f.ask('before-repair');
    await started.promise;
    f.route({ t: 'unpaired' });
    f.route({ t: 'pair.state', state: 'pending', code: 'ABCD' });
    f.route({ t: 'pair.state', state: 'paired', secret: 'second-fixture-pairing' });
    resume.resolve();
    await old;

    assert.equal(
      f.frames.some((frame) => frame.t === 'ask'),
      false,
    );
    assert.deepEqual(f.answers, [
      { type: 'ask.status', requestId: 'before-repair', state: 'failed', reason: 'failed' },
    ]);

    await f.ask('after-repair');
    f.accept('after-repair', 'after-repair-run');
    f.hand('after-repair-run');
    await setImmediate();
    assert.equal(f.frames.find((frame) => frame.t === 'ask').requestId, 'after-repair');
    assert.equal(f.owned.get(7).runId, 'after-repair-run');
  });
}

test('a Windows shell cannot open an arbitrary tab on the native channel', async () => {
  const f = await fixture();
  f.route({ t: 'tab.open', requestId, runId: 'r', url });
  assert.deepEqual(
    f.frames.map((frame) => [frame.t, frame.requestId]),
    [['tab.openFailed', requestId]],
  );
});

test('only losing the active content port releases a confirmed document on K2', async () => {
  const f = await fixture();
  const old = f.content();
  await f.open();
  const current = f.content();
  old.close();
  assert.equal(f.owned.get(7).selection.requestId, requestId);
  assert.ok(!f.frames.some((frame) => frame.t === 'tab.released'));
  current.close();
  assert.equal(f.owned.get(7), undefined);
  assert.equal(
    f.frames.filter((frame) => frame.t === 'tab.released' && frame.tabId === 7).length,
    1,
  );
  f.operation('f'.repeat(64));
  await setImmediate();
  assert.deepEqual(f.ops, []);
});
