import assert from 'node:assert/strict';
import { writeSync } from 'node:fs';
import { text } from 'node:stream/consumers';
import { createRequire } from 'node:module';
import { readScreenContext } from '../../../../../agent-service/dist/computer/screen-sharing.js';
import { ScreenShareBoard } from '../../../../../agent-service/dist/computer/screen-state.js';
import { SnapshotRegistry } from '../../../../../agent-service/dist/computer/snapshots.js';

const require = createRequire(
  new URL('../../../../../agent-service/package.json', import.meta.url),
);
const { ScreenContextReplySchema } = require('@atd/agent-contracts');
const { Value } = require('typebox/value');
const screens = new ScreenShareBoard();
const snapshots = new SnapshotRegistry();
const selected = ['window', 'page'];
screens.remember('task', 'run', {
  kind: 'screenShare',
  state: 'sharing',
  sources: [
    {
      sourceId: 'share-source',
      label: 'Selected',
      state: 'unavailable',
      reason: 'starting',
      sequence: 0,
      checkedAt: '2026-12-07T00:00:00Z',
    },
  ],
});
for (const id of selected.toReversed()) {
  snapshots.remember('run', id, 1, {
    observation: { ref: { id: 'previous', targetRefId: id } },
    facts: {},
  });
}
const reply = await readScreenContext(
  {
    screens,
    snapshots,
    hostGeneration: () => 1,
    isClosed: () => false,
    target: (run, id) => (run === 'run' && selected.includes(id) ? { id } : undefined),
    request: async (env, op) => {
      writeSync(1, JSON.stringify({ env, op }) + '\n');
      const value = JSON.parse(await text(process.stdin));
      assert.ok(Value.Check(ScreenContextReplySchema, value));
      return { kind: 'reply', reply: { ok: true, value } };
    },
  },
  'task',
  'run',
  undefined,
);
assert.deepEqual(
  reply.sources.map(({ sourceId, state }) => [sourceId, state]),
  [
    ['share-source', 'frame'],
    ['window', 'frame'],
    ['page', 'frame'],
  ],
);
assert.deepEqual(screens.get('task', 'run').sources, [{ sourceId: 'share-source', sequence: 7 }]);
