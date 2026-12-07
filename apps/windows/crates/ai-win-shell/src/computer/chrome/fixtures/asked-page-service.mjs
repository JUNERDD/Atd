import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const serviceRequire = createRequire(resolve('apps/agent-service/package.json'));
const { Value } = await import(pathToFileURL(serviceRequire.resolve('typebox/value')).href);
const { SubmitTaskRequestSchema } = await import(
  pathToFileURL(resolve('packages/agent-contracts/src/http.ts')).href
);
const { requestedOptions } = await import(
  pathToFileURL(resolve('apps/agent-service/src/tasks/submit-options.ts')).href
);

const [initial, reply] = JSON.parse(readFileSync(0, 'utf8'));
for (const request of [initial, reply]) {
  assert.equal(Value.Check(SubmitTaskRequestSchema, request), true);
  assert.equal(request.input.text, 'A selected question');
}
const material = (request, prior) => requestedOptions(request, prior, {}).instructions;
const first = material(initial, null);
const following = material(reply, { id: reply.taskId });
assert.match(first, /1\. button Save draft .*button:nth-of-type\(2\)/);
assert.match(first, /2\. paragraph .*Fixture notes/);
assert.match(following, /1\. paragraph .*Fixture notes/);
assert.doesNotMatch(following, /Save draft/);
