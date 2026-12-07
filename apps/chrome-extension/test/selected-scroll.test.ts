import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectedScroll } from '../src/content/selected-scroll.ts';

const page = {
  document: 'document-a',
  url: 'https://fixture.invalid/selected',
  focused: true,
  sensitive: false,
  ageOfInput: 900,
  now: 1_000,
  width: 800,
  height: 600,
  snaps: false,
};
const request = { document: page.document, url: page.url, direction: 'down', deadline: 2_500 };

test('a named scroll moves by at most one viewport, without accepting caller coordinates', () => {
  const unneeded = { ...request, left: 30_000, top: 30_000 };
  assert.deepEqual(selectedScroll(unneeded, page), { left: 0, top: 600 });
  assert.deepEqual(selectedScroll({ ...request, direction: 'left' }, page), { left: -800, top: 0 });
});

test('selected scroll refuses a changed, expired, recently used or protected document', () => {
  for (const unsafe of [
    { ...page, document: 'document-b' },
    { ...page, url: 'https://fixture.invalid/redirect' },
    { ...page, focused: false },
    { ...page, sensitive: true },
    { ...page, ageOfInput: 1 },
    { ...page, now: request.deadline },
    { ...page, snaps: true },
  ])
    assert.equal(selectedScroll(request, unsafe), undefined);
  assert.equal(selectedScroll({ ...request, direction: 'diagonal' }, page), undefined);
});
