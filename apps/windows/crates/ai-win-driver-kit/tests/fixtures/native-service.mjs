import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stepsAllowed } from '../../../../../agent-service/src/computer/step-checks.ts';

const { profile, foreground, background } = JSON.parse(readFileSync(0, 'utf8'));
const condition = { kind: 'textAppears', text: 'Completed' };
const wait = { kind: 'wait', condition, timeoutMs: 500 };
const reference = { ref: 'owned-observation.e1' };
const click = { kind: 'click', locator: reference };
const submit = { kind: 'press', effect: 'submit', locator: reference };

function allowed(steps, capabilities, foregroundAllowed, declared = true) {
  return stepsAllowed(
    {
      actionId: '5caf42b5-4021-4cf2-a188-2a2fcaa104ff',
      steps,
      ...(declared ? { postcondition: condition } : {}),
      observationRefId: 'owned-observation',
      targetRefId: 'owned-window',
    },
    {
      binding: { kind: 'native' },
      profile,
      targetRef: { capabilities },
      foregroundAllowed,
      capture: () => undefined,
    },
  ).ok;
}

assert.equal(allowed([click, wait], foreground, true), true);
assert.equal(allowed([click, wait], foreground, false), false);
assert.equal(allowed([click, wait], background, false), false);
assert.equal(allowed([submit, wait], background, false), true);
assert.equal(allowed([wait], background, false, false), true);
