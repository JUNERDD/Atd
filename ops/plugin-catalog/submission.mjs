import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { assembleApproved, prepareSubmission } from './submissions.mjs';

const {
  positionals: [command],
  values,
} = parseArgs({
  allowPositionals: true,
  options: { input: { type: 'string' }, output: { type: 'string' }, previous: { type: 'string' } },
});
assert(values.input && values.output, 'Pass --input and --output.');
const load = async (file) => JSON.parse(await readFile(file, 'utf8'));
const input = await load(values.input);
if (command === 'prepare') {
  const previous = values.previous ? await load(values.previous) : undefined;
  const approval = await prepareSubmission(input, values.output, { previous });
  console.log(JSON.stringify(approval, null, 2));
} else {
  assert.equal(command, 'assemble', 'Use prepare or assemble.');
  assert(
    Array.isArray(input),
    'The approval manifest must be an array of approved review digests.',
  );
  const approvals = input.map((approval) => ({
    ...approval,
    directory: path.resolve(path.dirname(values.input), approval.directory),
  }));
  await assembleApproved(approvals, path.join(values.output, 'targets'), new Date().toISOString());
}
