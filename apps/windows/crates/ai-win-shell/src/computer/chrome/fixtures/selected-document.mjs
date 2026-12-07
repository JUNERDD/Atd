import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { fixture } from '../../../../../../../chrome-extension/test/windows-page-fixture.ts';

const { command, conn, revoked } = JSON.parse(readFileSync(0, 'utf8'));
// One solid blue 8 × 6 JPEG for the extension’s synthetic browser surface.
const selected = await fixture(
  {},
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAGAAgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABQb/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCbgK0A/9k=',
);
const content = selected.content();
try {
  await selected.open();
  assert.equal(selected.answers[0]?.state, 'accepted');
  assert.equal(selected.owned.get(7)?.selection.documentId, 'browser-document-A');
  if (revoked) selected.navigate(false);
  selected.operation(conn, command.method, command.params);
  await setImmediate();
  const result = selected.frames.find((frame) => frame.conn === conn && frame.t === 'cdp');
  if (revoked) {
    assert.ok(!selected.ops.includes('scroll') && !selected.ops.includes('Page.captureScreenshot'));
    assert.equal(result?.msg.includes('"result"') ?? false, false);
  } else {
    assert.ok(result);
    assert.equal(
      selected.ops.includes(command.method === 'Atd.scrollSelected' ? 'scroll' : command.method),
      true,
    );
  }
  writeFileSync(1, JSON.stringify(result ? JSON.parse(result.msg) : null));
} finally {
  content.close();
  selected.windowsAccess.revokeAll();
}

// The shared Node test fixture also installs a test reporter. Stdout is this process’s JSON reply.
process.exit(0);
