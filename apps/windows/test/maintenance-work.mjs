// Called only by the installed, disposable-account maintenance fixture. Keep one loopback
// response in flight until the native request has failed and the same service is still ready.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, realpath, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { fakeModelServer } from '../../agent-service/test/fake-model-server.ts';

const [layout, work] = process.argv.slice(2);
assert.equal(process.platform, 'win32');
assert.equal(process.env.ATD_WINDOWS_ISOLATED_TESTS, '1');
assert.equal(
  await realpath(layout),
  await realpath(path.join(process.env.LOCALAPPDATA, 'Atd/current')),
);
assert.equal(path.dirname(await realpath(work)), await realpath(tmpdir()));
assert.match(path.basename(work), /^atd-refusal-[a-f0-9]{32}$/);
assert.equal(process.env.AI_AGENT_DATA_DIR, path.join(work, 'data'));
assert.equal(process.env.AI_ATD_HOME, path.join(work, 'home'));
const packed = (name) =>
  import(pathToFileURL(path.join(layout, 'resources/agent-service/dist', name)));
const { createService } = await packed('index.js');
const { prepareServe, readEndpoint, readLocalToken } = await packed('config.js');
const { heldMessageInput } = await packed('tasks/held-queue.js');
const resumed = 'Complete the queued update-refusal fixture.';
const later = 'Finish a new task after the update request ended.';
const unblock = Promise.withResolvers();
const model = await fakeModelServer(async (prompt) => {
  if (prompt.includes(resumed)) {
    await writeFile(path.join(work, 'active'), 'recovered model request', { flag: 'wx' });
    await unblock.promise;
  }
  return 'Fixture completed.';
});
process.env.AI_AGENT_TEMP_BASE_URL = model.baseUrl;
assert.equal(new URL(model.baseUrl).hostname, '127.0.0.1');
const prompt = createInterface({ input: process.stdin, terminal: false });
const commands = prompt[Symbol.asyncIterator]();
let seed;
async function api(base, token, route, options = {}) {
  assert.equal(new URL(base).hostname, '127.0.0.1');
  const response = await fetch(new URL(route, base), {
    ...options,
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  });
  assert.equal(response.status, 200, 'Fixture service returned HTTP ' + response.status);
  return response.json();
}
function submit(base, token, text) {
  return api(base, token, '/v1/tasks', {
    method: 'POST',
    body: JSON.stringify({
      operationId: randomUUID(),
      input: heldMessageInput(text),
      tools: [],
      memory: false,
    }),
  });
}
async function complete(base, token, run) {
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    const { task } = await api(base, token, '/v1/tasks/' + run.taskId);
    const current = task.runs.find(({ id }) => id === run.runId);
    assert.ok(current);
    if (current.status === 'completed') return;
    assert.ok(['running', 'queued'].includes(current.status), current.error ?? current.status);
    await delay(100);
  }
  throw new Error('The fixture task did not complete after native maintenance refusal.');
}
try {
  const data = process.env.AI_AGENT_DATA_DIR;
  const config = await prepareServe({ flagDir: data, host: '127.0.0.1', port: 0 });
  seed = await createService(config);
  const { url } = await seed.start();
  await api(url, config.token, '/v1/settings', {
    method: 'PATCH',
    body: JSON.stringify({ summaryTitles: false, nextSteps: false }),
  });
  seed.manager.pauseForDataImport();
  const queued = await submit(url, config.token, resumed);
  assert.equal(seed.ledger.run(queued.taskId, queued.runId).status, 'queued');
  await seed.stop();
  seed = undefined;
  // A file provides the readiness handshake even if dependencies log to stdout.
  await writeFile(path.join(work, 'seed.tmp'), JSON.stringify({ url: model.baseUrl }), {
    flag: 'wx',
  });
  await rename(path.join(work, 'seed.tmp'), path.join(work, 'seed.json'));
  const result = await commands.next();
  assert.equal(result.done, false, 'Maintenance controller closed before refusal.');
  const { pid } = JSON.parse(result.value);
  const endpoint = await readEndpoint(data);
  assert.ok(endpoint && endpoint.pid === pid && endpoint.serviceId === config.serviceId);
  assert.equal(endpoint.epoch, config.epoch + 1);
  const token = await readLocalToken(data, endpoint.serviceId);
  assert.ok(token);
  const current = await api(endpoint.url, token, '/v1/status');
  assert.equal(current.service.epoch, endpoint.epoch);
  assert.equal(current.draining, false);
  assert.equal(current.activeRuns, 1);
  assert.equal(await readFile(path.join(work, 'active'), 'utf8'), 'recovered model request');
  unblock.resolve();
  await complete(endpoint.url, token, queued);
  await complete(endpoint.url, token, await submit(endpoint.url, token, later));
  assert.equal(model.prompts.filter((text) => text.includes(resumed)).length, 1);
  assert.equal(model.prompts.filter((text) => text.includes(later)).length, 1);
  const ready = await api(endpoint.url, token, '/v1/status');
  assert.equal(ready.service.epoch, endpoint.epoch);
  assert.equal(ready.draining, false);
  assert.equal(ready.activeRuns, 0);
  console.log('Recovered and subsequent tasks completed in supervised epoch ' + endpoint.epoch);
} finally {
  unblock.resolve();
  prompt.close();
  await seed?.stop();
  await model.close();
}
