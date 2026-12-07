import assert from 'node:assert/strict';
import expected from './stream-subscriptions.json';
import { AgentStreamClient } from '../../../packages/agent-client/src/ws-client.ts';

const { test, vi } = globalThis;

test('actual renderer subscriptions match the vectors accepted by the Rust relay', async () => {
  const sent = [];
  let callbacks;
  const transport = {
    open(_url, handler) {
      callbacks = handler;
      return {
        send(text) {
          sent.push(JSON.parse(text));
        },
        close() {},
      };
    },
  };
  const options = { baseUrl: 'ai-app://renderer', transport };
  const handlers = { onSummaries() {}, onEvent() {}, onSnapshot() {} };
  const initial = new AgentStreamClient(options, handlers);
  const resumed = new AgentStreamClient(options, handlers, ['task-1', 'task_2']);
  vi.useFakeTimers();
  try {
    initial.connect();
    callbacks.onOpen();
    initial.close();
    resumed.connect();
    callbacks.onOpen();
    callbacks.onMessage(JSON.stringify({ type: 'summaries', epoch: 7, seq: 9, tasks: [] }));
    callbacks.onMessage(JSON.stringify({ type: 'resumed', seq: 15 }));
    callbacks.onClose(1012, 'service restarted');
    await vi.advanceTimersByTimeAsync(250);
    callbacks.onOpen();
    assert.deepEqual(sent, expected);
  } finally {
    initial.close();
    resumed.close();
    vi.useRealTimers();
  }
});
