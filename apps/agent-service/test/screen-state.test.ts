import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ScreenContextReplySchema,
  ScreenShareReplySchema,
  type ScreenContextReply,
  type ScreenShareReply,
  type VisualSource,
} from '@atd/agent-contracts';
import { Value } from 'typebox/value';
import { ScreenShareBoard } from '../dist/computer/screen-state.js';

const checkedAt = '2026-12-07T00:00:00.000Z';
const task = 'task';
const run = 'run';
const a = 'share-a';
const b = 'share-b';

function cursor(sourceId: string, sequence = 0) {
  return { sourceId, sequence };
}

function waiting(sourceId: string, sequence = 0): VisualSource {
  return {
    ...cursor(sourceId, sequence),
    label: sourceId,
    checkedAt,
    state: 'unavailable',
    reason: 'starting',
  };
}

function frame(sourceId: string, sequence: number): VisualSource {
  return {
    ...cursor(sourceId, sequence),
    label: sourceId,
    checkedAt,
    state: 'frame',
    capturedAt: checkedAt,
    width: 1,
    height: 1,
    mime: 'image/jpeg',
    base64: 'AA==',
  };
}

function remember(board: ScreenShareBoard, ...sources: VisualSource[]) {
  const reply = { kind: 'screenShare', state: 'sharing', sources } satisfies ScreenShareReply;
  assert.ok(Value.Check(ScreenShareReplySchema, reply), JSON.stringify(reply));
  board.remember(task, run, reply);
}

function read(
  board: ScreenShareBoard,
  sharedSources: ScreenContextReply['sharedSources'],
  sources: VisualSource[],
) {
  const reply = { kind: 'screenContext', sharedSources, sources } satisfies ScreenContextReply;
  assert.ok(Value.Check(ScreenContextReplySchema, reply), JSON.stringify(reply));
  board.read(task, run, reply.sharedSources, reply.sources);
}

test('selection and stop acknowledgements keep the cursor of an existing Windows source', () => {
  const board = new ScreenShareBoard();
  remember(board, waiting(a));
  assert.deepEqual(board.get(task, run)?.sources, [cursor(a)]);

  remember(board, frame(a, 7));
  remember(board, waiting(a), waiting(b));
  assert.deepEqual(board.get(task, run)?.sources, [cursor(a, 7), cursor(b)]);

  remember(board, waiting(a));
  assert.deepEqual(board.get(task, run)?.sources, [cursor(a, 7)]);
});

test('the screen-context image budget never rewinds a still-shared Windows source', () => {
  const board = new ScreenShareBoard();
  remember(board, frame(a, 7), waiting(b));
  read(board, [cursor(a), cursor(b)], [waiting(b), frame('observed-window', 13)]);
  assert.deepEqual(board.get(task, run)?.sources, [cursor(a, 7), cursor(b)]);

  read(board, [cursor(a), cursor(b)], [frame(a, 6), frame(b, 2)]);
  assert.deepEqual(board.get(task, run)?.sources, [cursor(a, 7), cursor(b, 2)]);
});

test('a macOS native snapshot only advances the cursor to an image that the reply carried', () => {
  const board = new ScreenShareBoard();
  const existing = 'b7ebfd23-1b0f-4316-9edd-3e122f9e0d5f';
  const added = '819eaa2c-dda3-4285-a1b3-fa1666f4523d';
  read(board, [cursor(existing, 12), cursor(added, 18)], [frame(existing, 9)]);
  assert.deepEqual(board.get(task, run)?.sources, [cursor(existing, 9), cursor(added)]);

  remember(
    board,
    {
      ...cursor(existing, 9),
      label: existing,
      checkedAt,
      state: 'unchanged',
    },
    waiting(added, 18),
  );
  assert.deepEqual(board.get(task, run)?.sources, [cursor(existing, 9), cursor(added)]);
});

test('membership removal resets the cursor for a reselected source and isolates runs and tasks', () => {
  const board = new ScreenShareBoard();
  remember(board, frame(a, 7), frame(b, 4));
  board.remember('different-task', run, {
    kind: 'screenShare',
    state: 'sharing',
    sources: [frame(a, 19)],
  });
  assert.deepEqual(board.get(task, run)?.sources, [cursor(a, 7), cursor(b, 4)]);
  assert.equal(board.get('different-task', run), undefined);
  board.remember('different-task', 'new-run', {
    kind: 'screenShare',
    state: 'sharing',
    sources: [waiting(a)],
  });
  assert.deepEqual(board.get('different-task', 'new-run')?.sources, [cursor(a)]);

  read(board, [cursor(b)], []);
  assert.deepEqual(board.get(task, run)?.sources, [cursor(b, 4)]);
  read(board, [cursor(a), cursor(b)], []);
  assert.deepEqual(board.get(task, run)?.sources, [cursor(a), cursor(b, 4)]);

  read(board, [], []);
  assert.equal(board.get(task, run), undefined);
});

test('disconnect and run cleanup discard delivery history while a cancelled picker leaves it intact', () => {
  const board = new ScreenShareBoard();
  remember(board, frame(a, 7));
  board.remember(task, run, { kind: 'screenShare', state: 'ended', reason: 'cancelled' });
  assert.deepEqual(board.get(task, run)?.sources, [cursor(a, 7)]);

  board.disconnected();
  assert.equal(board.get(task, run), undefined);
  assert.deepEqual(board.takeNotice(task, run), {
    kind: 'screenShare',
    state: 'ended',
    reason: 'disconnected',
  });
  remember(board, waiting(a));
  assert.deepEqual(board.get(task, run)?.sources, [cursor(a)]);

  remember(board, frame(a, 8));
  board.forget(run);
  remember(board, waiting(a));
  assert.deepEqual(board.get(task, run)?.sources, [cursor(a)]);
});
