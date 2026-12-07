import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { parse, WpsSelectionEventSchema, type WpsSelectionEvent } from '@atd/agent-contracts';
import { Type } from 'typebox';

const script = await readFile(new URL('../addons/wps-selection/main.js', import.meta.url), 'utf8');
const requestId = '1'.repeat(24);
const Snapshot = Type.Object(
  { requestId: Type.Literal(requestId), event: WpsSelectionEventSchema },
  { additionalProperties: false },
);

type SheetWindow = { Caption: string; Hwnd?: unknown };
type Control = { onmessage?: (message: { data: string }) => void };

function assertCleared(event: WpsSelectionEvent) {
  assert.equal(event.kind, 'clear');
  assert.equal(event.hasContent, false);
  assert.equal(event.windowHandle, undefined);
}

function sheetWindow(Hwnd: unknown): SheetWindow {
  return { Caption: 'Workbook', Hwnd };
}

function loadAddin(initial: SheetWindow, selectOnLoad = true) {
  const listeners = new Map<string, () => void>();
  const stream: Control = {};
  let payload: string | undefined;
  let expire: (() => void) | undefined;
  let countCalls = 0;
  let now = 5000;
  const sheet = {
    ActiveWindow: initial,
    Selection: { Worksheet: { UsedRange: {} } },
    Intersect: () => ({}),
    WorksheetFunction: { CountA: () => ++countCalls },
    ApiEvent: {
      AddApiEventListener: (name: string, handler: () => void) => listeners.set(name, handler),
      RemoveApiEventListener: (name: string) => listeners.delete(name),
    },
  };
  const window: { addEventListener(): void; OnAtdSelectionLoad?: () => boolean } = {
    addEventListener() {},
  };
  runInNewContext(script, {
    Application: sheet,
    Date: { now: () => now },
    URL,
    window,
    document: {
      currentScript: { src: 'https://example.test/main.js' },
      querySelector: () => ({ content: 'test-revision' }),
    },
    setTimeout(callback: () => void) {
      expire = callback;
      return 1;
    },
    clearTimeout() {
      expire = undefined;
    },
    EventSource: class {
      constructor() {
        return stream;
      }
    },
    XMLHttpRequest: class {
      open() {}
      setRequestHeader() {}
      onloadend?: () => void;
      send(body: string) {
        payload = body;
        this.onloadend?.();
      }
    },
  });
  assert.equal(window.OnAtdSelectionLoad?.(), true);
  function control(message: object) {
    assert.ok(stream.onmessage);
    stream.onmessage({ data: JSON.stringify({ enabled: true, ...message }) });
  }
  function fire(name: string) {
    const change = listeners.get(name);
    assert.ok(change);
    change();
  }
  const select = () => fire('SheetSelectionChange');
  control({});
  if (selectOnLoad) select();
  return {
    sheet,
    select,
    fire,
    setTime: (time: number) => {
      now = time;
    },
    countCalls: () => countCalls,
    expire: () => expire?.(),
    sample(since = 0) {
      payload = undefined;
      control({ requestId, since });
      assert.ok(payload);
      return parse(Snapshot, JSON.parse(payload)).event;
    },
  };
}

test('ET selection samples bind the signed or unsigned HWND to the request', () => {
  for (const [raw, canonical] of [
    [1, 1],
    [0x7fffffff, 0x7fffffff],
    [-0x80000000, 0x80000000],
    [-1, 0xffffffff],
    [0x80000000, 0x80000000],
    [0xffffffff, 0xffffffff],
  ] as const) {
    const addin = loadAddin(sheetWindow(raw));
    const event = addin.sample();
    assert.equal(event.kind, 'cells');
    assert.equal(event.hasContent, true);
    assert.equal(event.windowHandle, canonical);
    assert.equal(addin.countCalls(), 1);
    addin.expire();
    assert.equal(addin.sample().windowHandle, undefined);
    assert.equal(addin.countCalls(), 1);
  }
});

test('same-caption switch rejects the original event before accessing a range', () => {
  const addin = loadAddin(sheetWindow(91));
  addin.sheet.ActiveWindow = sheetWindow(92);
  assertCleared(addin.sample());
  assert.equal(addin.countCalls(), 0);

  addin.select();
  assert.equal(addin.sample().windowHandle, 92);
  assert.equal(addin.countCalls(), 1);
});

test('initial context, activated windows and clear events never emit handles or read cells', () => {
  let reads = 0;
  const addin = loadAddin(
    {
      Caption: 'Workbook',
      get Hwnd() {
        return ++reads;
      },
    },
    false,
  );
  for (const trigger of [undefined, 'WindowActivate', 'SheetDeactivate']) {
    if (trigger) addin.fire(trigger);
    const event = addin.sample();
    assert.equal(event.kind, trigger === 'SheetDeactivate' ? 'clear' : 'context');
    assert.equal(event.hasContent, false);
    assert.equal(event.windowHandle, undefined);
  }
  assert.equal(reads, 0);
  assert.equal(addin.countCalls(), 0);
});

test('pre-gesture, future and expired cells never query content even with a delayed timer', () => {
  for (const [now, since] of [
    [5000, 5001],
    [4999, 5000],
    [7001, 5000],
  ] as const) {
    const addin = loadAddin(sheetWindow(91));
    addin.setTime(now);
    assertCleared(addin.sample(since));
    assert.equal(addin.countCalls(), 0);
  }
  const addin = loadAddin(sheetWindow(91));
  addin.setTime(7000);
  assert.equal(addin.sample(5000).windowHandle, 91);
  addin.sheet.WorksheetFunction.CountA = () => {
    addin.setTime(7001);
    return 1;
  };
  const late = addin.sample(5000);
  assert.equal(late.windowHandle, undefined);
  assert.equal(late.hasContent, false);
});

test('an HWND getter that silently activates a namesake during final validation discards the result', () => {
  for (const changedRead of [1, 2]) {
    let afterCount = false;
    let postCountReads = 0;
    const source = {
      Caption: 'Workbook',
      get Hwnd() {
        if (afterCount && ++postCountReads === changedRead)
          addin.sheet.ActiveWindow = sheetWindow(92);
        return 91;
      },
    };
    const addin = loadAddin(source);
    addin.sheet.WorksheetFunction.CountA = () => {
      afterCount = true;
      return 1;
    };
    assertCleared(addin.sample());
  }
});

test('fresh COM wrappers for a stable window retain the sampled HWND', () => {
  const addin = loadAddin(sheetWindow(91));
  Object.defineProperty(addin.sheet, 'ActiveWindow', { get: () => sheetWindow(91) });
  assert.equal(addin.sample().windowHandle, 91);
});

test('losing the HWND during CountA discards the result, even if the old window returns', () => {
  for (const change of ['switch', 'unavailable', 'events'] as const) {
    const source = sheetWindow(91);
    const addin = loadAddin(source);
    addin.sheet.WorksheetFunction.CountA = () => {
      addin.sheet.ActiveWindow = sheetWindow(change === 'unavailable' ? undefined : 92);
      if (change === 'events') {
        addin.select();
        addin.sheet.ActiveWindow = source;
        addin.select();
      }
      return 1;
    };
    assertCleared(addin.sample());
    addin.sheet.ActiveWindow = source;
    addin.sheet.WorksheetFunction.CountA = () => 1;
    assert.equal(addin.sample().kind, change === 'events' ? 'cells' : 'clear');
  }
});

test('a switch during range lookup skips the content query', () => {
  const addin = loadAddin(sheetWindow(91));
  addin.sheet.Intersect = () => {
    addin.sheet.ActiveWindow = sheetWindow(92);
    return {};
  };
  assertCleared(addin.sample());
  assert.equal(addin.countCalls(), 0);
});

test('legacy hosts retain title checks and never emit or acquire a guessed HWND', () => {
  const windows: SheetWindow[] = [
    { Caption: 'Workbook' },
    {
      Caption: 'Workbook',
      get Hwnd() {
        throw new Error('unsupported');
      },
    },
    ...[0, -0, 1.5, NaN, Infinity, -Infinity, -0x80000001, 0x100000000, '12', null, true].map(
      sheetWindow,
    ),
  ];
  for (const win of windows) {
    const addin = loadAddin(win);
    const event = addin.sample();
    assert.equal(event.kind, 'cells');
    assert.equal(event.hasContent, true);
    assert.equal(Object.hasOwn(event, 'windowHandle'), false);
    addin.sheet.ActiveWindow = sheetWindow(123);
    assert.equal(addin.sample().windowHandle, undefined);
  }
  const addin = loadAddin({ Caption: 'Workbook' });
  addin.sheet.ActiveWindow = { Caption: 'Other workbook' };
  assert.equal(addin.sample().kind, 'clear');
  assert.equal(addin.countCalls(), 0);
});

test('the service wire accepts old events and only canonical UInt32 window handles', () => {
  const legacy = loadAddin({ Caption: 'Workbook' }).sample();
  assert.deepEqual(parse(WpsSelectionEventSchema, legacy), legacy);
  for (const raw of [0, -1, 0x100000000, 1.5, NaN, Infinity, '1', null, true]) {
    assert.throws(() => parse(WpsSelectionEventSchema, { ...legacy, windowHandle: raw }));
  }
  assert.throws(() => parse(WpsSelectionEventSchema, { ...legacy, formula: 'fixture' }));
});
