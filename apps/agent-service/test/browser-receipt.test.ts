import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from 'playwright-core';
import { z } from 'zod';
import { requireNewTextLine, wait } from '../dist/computer/worker/conditions.js';
import type { Operation } from '../dist/computer/worker/operations.js';
import type { Pages } from '../dist/computer/worker/pages.js';
import {
  pressInput,
  waitInput,
  waitOutput,
  type WaitCondition,
} from '../dist/computer/worker/schemas.js';

const exact = { kind: 'exactTextLine', text: '回执 1' } as const;
const fresh = { ...exact, baselineId: 'before' };

function readCondition(condition: WaitCondition, before: string, current: string) {
  const op: Operation = {
    signal: new AbortController().signal,
    dispatched: false,
    observationVersion: 1,
  };
  const page = { isClosed: () => false } as Page;
  const pages: Pick<Pages, 'withPage' | 'readDocument' | 'text' | 'baseline'> = {
    withPage: async (_op, _id, read) => read(page),
    readDocument: async () => ({
      url: 'https://example.com/receipt',
      title: '',
      navigationGeneration: 1,
    }),
    text: async () => current,
    baseline: () => before,
  };
  return wait(pages as Pages, op, {
    pageId: 'fixture',
    condition: waitInput.condition.parse(condition),
    timeoutMs: 1,
  });
}

test('a fresh exact receipt verifies the displayed 0 to 1 change', async () => {
  const before = 'Register\n回执 0';
  assert.equal((await readCondition({ ...fresh, absent: true }, before, before)).satisfied, true);
  assert.deepEqual(await readCondition(fresh, before, 'Register\n回执 1'), {
    satisfied: true,
    evidence: [{ kind: 'text', summary: '回执 1' }],
  });
});

test('a receipt visible before input is refused against the baseline or the current page', async () => {
  const preflight = { ...fresh, absent: true } as const;
  await assert.rejects(readCondition(preflight, '回执 1', '回执 1'), { code: 'unsupported' });
  await assert.rejects(readCondition(preflight, '回执 0', '回执 1'), { code: 'unsupported' });
  await assert.rejects(readCondition(fresh, '回执 1', '回执 1'), { code: 'unsupported' });
  assert.throws(() => requireNewTextLine('Register\n回执 1', '回执 1'), { code: 'unsupported' });
});

test('unchanged and longer numbers do not confirm a receipt or resolve it later', async () => {
  await assert.rejects(readCondition(fresh, '回执 0', '回执 0'), { code: 'timeout' });
  await assert.rejects(readCondition(fresh, '回执 0', '回执 10'), { code: 'timeout' });
  await assert.rejects(readCondition(exact, '回执 10', '回执 10'), { code: 'timeout' });
});

test('an ordinary text wait retains substring matching', async () => {
  assert.equal(
    (await readCondition({ kind: 'textAppears', text: '回执 1' }, '', '回执 10')).satisfied,
    true,
  );
});

test('the new check retains old press requests and wait replies', () => {
  const press = { pageId: 'fixture', ref: '1.1', observationVersion: 1, requireEnabled: true };
  assert.deepEqual(z.strictObject(pressInput).parse(press), press);
  const reply = {
    ok: true,
    dispatched: false,
    satisfied: true,
    evidence: [{ kind: 'text', summary: '回执 1' }],
  };
  assert.deepEqual(z.strictObject(waitOutput).parse(reply), reply);
});
