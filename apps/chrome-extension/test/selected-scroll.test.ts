import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  currentPageSelection,
  installSelectedScroll,
  safeDocument,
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

test('safeDocument admits unfocused Side Panel/popup documents on body/root and still rejects unsafe states', () => {
  const makeEl = (extra: Record<string, unknown> = {}) =>
    ({
      isContentEditable: false,
      getAttribute: () => null,
      ...extra,
    }) as unknown as HTMLElement;
  const body = makeEl();
  const root = makeEl();
  const baseDoc = {
    activeElement: body,
    body,
    documentElement: root,
    hasFocus: () => false,
    visibilityState: 'visible' as DocumentVisibilityState,
    designMode: 'off',
  };
  const baseWin = {
    location: { href: page.url } as Location,
    frames: { length: 0 } as Window,
  };

  assert.equal(safeDocument(page.url, baseDoc, baseWin), true);
  assert.equal(safeDocument(page.url, { ...baseDoc, activeElement: root }, baseWin), true);

  assert.equal(safeDocument('https://other.invalid/', baseDoc, baseWin), false);
  assert.equal(safeDocument(page.url, { ...baseDoc, visibilityState: 'hidden' }, baseWin), false);
  assert.equal(safeDocument(page.url, { ...baseDoc, activeElement: null }, baseWin), false);
  assert.equal(safeDocument(page.url, { ...baseDoc, activeElement: makeEl() }, baseWin), false);
  assert.equal(safeDocument(page.url, { ...baseDoc, designMode: 'on' }, baseWin), false);
  assert.equal(
    safeDocument(page.url, baseDoc, { ...baseWin, frames: { length: 1 } as Window }),
    false,
  );
  const editableBody = makeEl({ isContentEditable: true });
  assert.equal(
    safeDocument(
      page.url,
      { ...baseDoc, body: editableBody, activeElement: editableBody },
      baseWin,
    ),
    false,
  );
  const textboxBody = makeEl({
    getAttribute: (name: string) => (name === 'role' ? 'textbox' : null),
  });
  assert.equal(
    safeDocument(page.url, { ...baseDoc, body: textboxBody, activeElement: textboxBody }, baseWin),
    false,
  );
});

test('atd.selected-scroll runs when document.hasFocus() is false on a safe visible body', () => {
  let handler: (message: unknown, sender: unknown, reply: (value: unknown) => void) => void;
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      runtime: {
        id: 'fixture',
        onMessage: { addListener: (callback: typeof handler) => (handler = callback) },
      },
    },
  });
  const body = { isContentEditable: false, getAttribute: () => null };
  const scrollingElement = {
    clientWidth: 800,
    clientHeight: 600,
    scrollLeft: 0,
    scrollTop: 0,
    scrollBy({ left = 0, top = 0 }: { left?: number; top?: number }) {
      scrollingElement.scrollLeft += left;
      scrollingElement.scrollTop += top;
    },
  };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      title: 'fixture title',
      activeElement: body,
      body,
      documentElement: body,
      hasFocus: () => false,
      visibilityState: 'visible',
      designMode: 'off',
      scrollingElement,
      addEventListener: () => {},
    },
  });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      location: { href: page.url },
      frames: { length: 0 },
      addEventListener: () => {},
    },
  });
  Object.defineProperty(globalThis, 'getComputedStyle', {
    configurable: true,
    value: () => ({ scrollSnapType: 'none' }),
  });
  installSelectedScroll();
  const selection = currentPageSelection()!;
  const replies: unknown[] = [];
  handler!(
    {
      type: 'atd.selected-scroll',
      url: page.url,
      document: selection.document,
      direction: 'down',
      deadline: Date.now() + 2_000,
    },
    { id: 'fixture' },
    (reply) => replies.push(reply),
  );
  assert.deepEqual(replies, [{ scroll: 'moved' }]);
  assert.equal(scrollingElement.scrollTop, 600);
});
