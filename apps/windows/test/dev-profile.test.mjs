import assert from 'node:assert/strict';
import { win32 } from 'node:path';
import { test } from 'node:test';
import { serviceDataOverride } from '../scripts/dev-profile.mjs';

test('development shell and service resolve the same profile across their working directories', () => {
  const root = 'C:\\checkout';
  const serviceCwd = win32.join(root, 'apps/agent-service');
  for (const value of [' profiles/test ', '../shared profile', 'D:\\existing profile']) {
    const env = serviceDataOverride(root, value);
    const fromShell = win32.resolve(root, env.AI_AGENT_DATA_DIR);
    const fromService = win32.resolve(serviceCwd, value.trim());
    assert.equal(fromShell, fromService);
    assert.ok(win32.isAbsolute(env.AI_AGENT_DATA_DIR));
  }
  assert.deepEqual(serviceDataOverride(root, undefined), {});
  assert.deepEqual(serviceDataOverride(root, '   '), {});
});
