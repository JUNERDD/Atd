import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  currentPageSelection,
  installSelectedScroll,
  selectedScroll,
} from '../src/content/selected-scroll.ts';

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

test('the isolated top-level probe binds the exact URL and rotates a cached document on pagehide', () => {
  const events = new Map<string, () => void>();
  let handler: (message: unknown, sender: unknown, reply: (value: unknown) => void) => void;
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      runtime: {
        id: 'fixture',
        onMessage: {
          addListener: (callback: typeof handler) => {
            handler = callback;
          },
        },
      },
    },
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      title: 'fixture title',
      visibilityState: 'visible',
      addEventListener: () => {},
    },
  });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      location: { href: page.url },
      addEventListener: (name: string, callback: () => void) => events.set(name, callback),
    },
  });
  installSelectedScroll();

  const selection = currentPageSelection();
  assert.match(selection!.document, /^[0-9a-f-]{36}$/u);
  assert.equal(selection!.url, page.url);
  const protectedReplies: unknown[] = [];
  const request = { type: 'atd.page-selection' };
  handler!(request, { id: 'untrusted' }, (reply) => protectedReplies.push(reply));
  assert.deepEqual(protectedReplies, []);
  handler!(request, { id: 'fixture' }, (reply) => protectedReplies.push(reply));
  assert.deepEqual(protectedReplies, [{ ...selection, title: 'fixture title', visible: true }]);

  events.get('pagehide')!();
  assert.equal(currentPageSelection()!.url, page.url);
  assert.notEqual(currentPageSelection()!.document, selection!.document);
});
