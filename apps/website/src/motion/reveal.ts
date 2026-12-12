import { createTextEffects, isTextEffect } from './text-effects';

const ITEM = '[data-reveal]';
const GROUP = '[data-reveal-group]';
const REDUCED = '(prefers-reduced-motion: reduce)';
/** Default delay between the items of a group, in DOM order. */
const GROUP_STAGGER = 70;
/** Delay between targets that come into view in the same frame, top to bottom. */
const BATCH_STAGGER = 70;
/** Later arrivals in one batch share the last slot, so a long batch never drags. */
const BATCH_MAX = 6;
/**
 * The session key that says the site's bars have dropped in during this visit; the page template's
 * inline script reads it before first paint, so a page opened after that shows them in place.
 */
const BARS_ENTERED = 'atd-bars-entered';

function recordBarsEntered(): void {
  try {
    sessionStorage.setItem(BARS_ENTERED, '1');
  } catch {
    // Storage refused (a private window's quota, a blocked origin): the bars drop in on every page.
  }
}

function ms(value: string | undefined, fallback: number): number {
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** The group an item or a nested group belongs to: its nearest group ancestor. */
function groupOf(element: Element): Element | null {
  return element.parentElement?.closest(GROUP) ?? null;
}

export interface RevealController {
  /** Watches content on the page that has not revealed yet, and forgets removed content. */
  scan(): void;
  /** Stops everything. */
  stop(): void;
}

/** Whether entrances play: the visitor allows motion and the page's inline script marked the root. */
export function allowsMotion(): boolean {
  return document.documentElement.hasAttribute('data-motion') && !matchMedia(REDUCED).matches;
}

/**
 * Reveals content as it scrolls into view, once, for the attribute protocol in styles/motion.css:
 *
 * - `data-reveal="<effect>"` marks an item. A loose item (outside any group) has its own trigger.
 * - `data-reveal-group` marks a container whose items (those whose nearest group it is) reveal
 *   together when it comes into view, `data-reveal-stagger` ms apart (default 70) in DOM order.
 *   A group nested in another has its own trigger, unless it is also an item of the outer group:
 *   then its items follow its own entrance, timed from its slot.
 * - `data-reveal-delay` adds ms to a group or a loose item; on a group's item it replaces the
 *   item's stagger slot.
 * - `data-reveal-lead` reserves the group's stagger slots. Later targets arriving during that
 *   sequence start after the group's last direct item has begun.
 * - A loose `drop` item (a fixed bar, hidden off screen) enters with the page instead, on the
 *   first page of a visit; later pages in the tab show it in place (styles/motion.css).
 *
 * Revealing sets `--rv-delay` and `data-revealed` on each item (CSS plays the effect) and on the
 * group, and starts text effects. Without the root's `data-motion` (reduced motion, or no inline
 * script) items are marked revealed with no effects, so `useRevealed` and `[data-revealed]` styles
 * still see the moment content arrives.
 *
 * The controller lives as long as the app; `scan` hands it the content on the page, first after
 * hydration and again after each client navigation. Filtering and pagination can also add items
 * to a mounted page. Content that stays mounted keeps its reveal state.
 */
export function initReveal(): RevealController {
  const root = document.documentElement;
  const motion = allowsMotion();
  const texts = createTextEffects();
  const pending = new Set<HTMLElement>();

  const start = (item: HTMLElement, delay: number) => {
    item.style.setProperty('--rv-delay', `${Math.round(delay)}ms`);
    const effect = item.dataset.reveal;
    item.setAttribute('data-revealed', '');
    if (motion && isTextEffect(effect)) texts.play(item, effect, delay);
  };

  const revealGroup = (group: HTMLElement, base: number) => {
    const stagger = ms(group.dataset.revealStagger, GROUP_STAGGER);
    const items = Array.from(group.querySelectorAll<HTMLElement>(ITEM)).filter(
      (item) => groupOf(item) === group,
    );
    let lastStart = base;
    items.forEach((item, index) => {
      const delay = base + ms(item.dataset.revealDelay, index * stagger);
      start(item, delay);
      if (item.matches(GROUP)) revealGroup(item, delay);
      lastStart = Math.max(lastStart, delay);
    });
    group.setAttribute('data-revealed', '');
    return lastStart;
  };

  const reveal = (target: HTMLElement, extra: number) => {
    pending.delete(target);
    observer.unobserve(target);
    const delay = extra + ms(target.dataset.revealDelay, 0);
    if (target.matches(ITEM)) start(target, delay);
    return target.matches(GROUP) ? revealGroup(target, delay) : delay;
  };

  let lead: { target: HTMLElement; nextStart: number } | undefined;
  const revealBatch = (arrivals: { target: HTMLElement; box: DOMRectReadOnly }[]) => {
    arrivals.sort((a, b) => a.box.top - b.box.top || a.box.left - b.box.left);
    const now = performance.now();
    if (lead && (lead.nextStart <= now || !lead.target.isConnected)) lead = undefined;
    let slot = 0;
    for (const { target } of arrivals) {
      if (!pending.has(target)) continue;
      const leadDelay =
        lead &&
        (lead.target.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
          ? lead.nextStart - now
          : 0;
      if (target.hasAttribute('data-reveal-lead')) {
        // An introduction starts its own sequence without waiting for cards from the section above.
        const lastStart = reveal(target, leadDelay);
        lead = { target, nextStart: now + lastStart + BATCH_STAGGER };
        slot = 0;
      } else {
        reveal(target, leadDelay + Math.min(slot, BATCH_MAX) * BATCH_STAGGER);
        slot += 1;
      }
    }
  };

  // Content reveals once its top is a little way into the viewport, so the effect is seen. Content
  // already on screen at its first report (the first screen, or wherever a reload restores the page)
  // reveals with the page, even in the band along the bottom edge that a scroll has to clear.
  const reported = new WeakSet<Element>();
  const arrived = (entry: IntersectionObserverEntry) => {
    const first = !reported.has(entry.target);
    reported.add(entry.target);
    if (entry.isIntersecting) return true;
    const box = entry.boundingClientRect;
    return first && box.top < innerHeight && box.bottom > 0;
  };
  const observer = new IntersectionObserver(
    (entries) => {
      revealBatch(
        entries.flatMap((entry) =>
          entry.target instanceof HTMLElement && arrived(entry)
            ? [{ target: entry.target, box: entry.boundingClientRect }]
            : [],
        ),
      );
    },
    { rootMargin: '0px 0px -8% 0px' },
  );

  // Content in the page's last few percent never crosses that line; at the end of the page, anything
  // still waiting on screen reveals.
  const sentinel = document.createElement('div');
  sentinel.setAttribute('aria-hidden', 'true');
  sentinel.className = 'reveal-end';
  document.body.append(sentinel);
  const end = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    revealBatch(
      Array.from(pending, (target) => ({ target, box: target.getBoundingClientRect() })).filter(
        ({ box }) => box.top < innerHeight && box.bottom > 0,
      ),
    );
  });

  const watch = (target: HTMLElement) => {
    if (pending.has(target) || target.hasAttribute('data-revealed')) return;
    pending.add(target);
    observer.observe(target);
  };
  const scan = () => {
    for (const target of pending) {
      if (target.isConnected) continue;
      pending.delete(target);
      observer.unobserve(target);
    }
    for (const group of document.querySelectorAll<HTMLElement>(GROUP)) {
      // A group that is an item of an outer group reveals with it.
      if (!(group.matches(ITEM) && groupOf(group))) watch(group);
    }
    let bars = false;
    for (const item of document.querySelectorAll<HTMLElement>(ITEM)) {
      if (groupOf(item) || item.matches(GROUP)) continue;
      // A dropping bar is fixed, and its hidden state is off screen: it enters with the page.
      if (item.dataset.reveal !== 'drop') watch(item);
      else if (!item.hasAttribute('data-revealed')) {
        reveal(item, 0);
        bars = true;
      }
    }
    if (bars) recordBarsEntered();
    // A fresh first report for the end of the page, which may already be on screen.
    end.unobserve(sentinel);
    end.observe(sentinel);
  };

  const targets = `${ITEM}, ${GROUP}`;
  const changes = new MutationObserver((records) => {
    const needsScan = records.some(({ addedNodes, removedNodes }) =>
      [...addedNodes, ...removedNodes].some(
        (node) =>
          node instanceof HTMLElement && (node.matches(targets) || node.querySelector(targets)),
      ),
    );
    if (needsScan) scan();
  });
  changes.observe(document.body, { childList: true, subtree: true });
  root.setAttribute('data-motion-ready', '');

  return {
    scan,
    stop() {
      changes.disconnect();
      observer.disconnect();
      end.disconnect();
      sentinel.remove();
      texts.stop();
      pending.clear();
      root.removeAttribute('data-motion-ready');
    },
  };
}
