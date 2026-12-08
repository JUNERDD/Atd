import type { PageSelection } from '../messages/page-selection.ts';

let revision: string | undefined;

export function currentPageSelection(): PageSelection | undefined {
  return revision === undefined ? undefined : { document: revision, url: window.location.href };
}

export type ScrollDirection = 'up' | 'down' | 'left' | 'right';

export function isScrollDirection(value: unknown): value is ScrollDirection {
  return value === 'up' || value === 'down' || value === 'left' || value === 'right';
}

const INPUT_PAUSE = 450;
const MAX_DEADLINE = 5_000;
const MAX_VIEWPORT = 16_384;

interface ScrollGuard {
  document: string;
  url: string;
  focused: boolean;
  sensitive: boolean;
  ageOfInput: number;
  now: number;
  width: number;
  height: number;
  snaps: boolean;
}

export function selectedScroll(
  request: object,
  page: ScrollGuard,
): { left: number; top: number } | undefined {
  const deadline: unknown = Reflect.get(request, 'deadline');
  const direction: unknown = Reflect.get(request, 'direction');
  if (
    Reflect.get(request, 'document') !== page.document ||
    Reflect.get(request, 'url') !== page.url ||
    !page.focused ||
    page.sensitive ||
    page.snaps ||
    page.ageOfInput < INPUT_PAUSE ||
    typeof deadline !== 'number' ||
    !Number.isSafeInteger(deadline) ||
    deadline <= page.now ||
    deadline > page.now + MAX_DEADLINE ||
    page.width <= 0 ||
    page.height <= 0 ||
    page.width > MAX_VIEWPORT ||
    page.height > MAX_VIEWPORT ||
    !isScrollDirection(direction)
  )
    return undefined;
  return {
    left: direction === 'left' ? -page.width : direction === 'right' ? page.width : 0,
    top: direction === 'up' ? -page.height : direction === 'down' ? page.height : 0,
  };
}

export function safeDocument(
  expectedUrl: unknown,
  doc: Pick<
    Document,
    'activeElement' | 'body' | 'documentElement' | 'visibilityState' | 'designMode'
  > = document,
  win: Pick<Window, 'location' | 'frames'> = window,
): boolean {
  const focus = doc.activeElement;
  // Body/root focus is the only positively identified non-editable focus. Do not probe values,
  // children of editable controls or opaque frames and shadow roots. Side panel and popup
  // attachment keep WebContents focus outside the tab while verifyVisibleSelectedTab proves
  // the tab is active and its window is focused.
  return (
    expectedUrl === win.location.href &&
    doc.visibilityState === 'visible' &&
    focus !== null &&
    (focus === doc.body || focus === doc.documentElement) &&
    win.frames.length === 0 &&
    doc.designMode !== 'on' &&
    !(focus as Partial<HTMLElement>).isContentEditable &&
    (focus.getAttribute('role') ?? '').trim().toLowerCase() !== 'textbox'
  );
}

export function installSelectedScroll(): void {
  revision = crypto.randomUUID();
  let epoch = 0;
  const changed = () => {
    epoch += 1;
  };
  for (const event of ['focusin', 'focusout', 'visibilitychange']) {
    document.addEventListener(event, changed, true);
  }
  for (const event of ['focus', 'blur', 'pagehide', 'pageshow']) {
    window.addEventListener(event, changed, true);
  }
  window.addEventListener(
    'pagehide',
    () => {
      revision = crypto.randomUUID();
    },
    true,
  );
  let lastInput = Number.NEGATIVE_INFINITY;
  for (const event of ['pointerdown', 'touchstart', 'keydown', 'wheel']) {
    window.addEventListener(
      event,
      (input) => {
        if (input.isTrusted) lastInput = performance.now();
      },
      { capture: true, passive: true },
    );
  }
  chrome.runtime.onMessage.addListener((message: unknown, sender, reply) => {
    if (sender.id !== chrome.runtime.id || typeof message !== 'object' || message === null) return;
    const type: unknown = Reflect.get(message, 'type');
    if (type === 'atd.page-selection') {
      const page = currentPageSelection();
      reply(
        page !== undefined
          ? { ...page, title: document.title, visible: document.visibilityState === 'visible' }
          : { refused: true },
      );
      return;
    }
    const admitted = revision !== undefined && safeDocument(Reflect.get(message, 'url'));
    if (type === 'atd.selected-document') {
      reply(admitted ? { document: revision, epoch } : { refused: true });
      return;
    }
    if (type !== 'atd.selected-scroll') return;

    const root = document.scrollingElement;
    if (root === null || revision === undefined || !admitted) {
      reply({ scroll: 'refused' });
      return;
    }
    const delta = selectedScroll(message, {
      document: revision,
      url: window.location.href,
      focused: true,
      sensitive: false,
      ageOfInput: performance.now() - lastInput,
      now: Date.now(),
      width: root.clientWidth,
      height: root.clientHeight,
      snaps: getComputedStyle(root).scrollSnapType !== 'none',
    });
    if (delta === undefined) {
      reply({ scroll: 'refused' });
      return;
    }
    const beforeX = root.scrollLeft;
    const beforeY = root.scrollTop;
    root.scrollBy({ ...delta, behavior: 'instant' });
    const moved = beforeX !== root.scrollLeft || beforeY !== root.scrollTop;
    reply({ scroll: moved ? 'moved' : 'boundary' });
  });
}
