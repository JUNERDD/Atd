import { Globe, Plus, Reply, SquareMousePointer, X, createElement, type IconNode } from 'lucide';
import type { PickedElement, RunView } from '../../channel/payloads.ts';
import { turnTitle } from '../../messages/views.ts';
import { getPlatformPolicy, type PlatformPolicy } from '../../platform.ts';
import { h, iconAttrs } from '../dom.ts';
import { t } from '../i18n.ts';
import type { InspectedElement } from '../inspector/inspector.ts';
import {
  readWindowsPick,
  sameWindowsPickPage,
  type WindowsPick,
} from '../inspector/windows-pick.ts';
import { currentPageSelection } from '../selected-scroll.ts';
import type { ChipStrip } from './chip-strip.ts';

/** The most elements one request carries (the `ask` frame's `elements`). */
export const MAX_ELEMENTS = 5;

export interface ContextEvents {
  /** The person added or removed something: the field takes focus back, the HUD follows. */
  changed(): void;
  /** A picked element's chip is hovered or focused (its element, if the page still has it), or no longer is. */
  highlight(element: Element | null): void;
}

/** The conversation a request replies to: its task, the turn it follows, and that turn's name. */
export interface ReplyTarget {
  taskId: string;
  runId: string;
  label: string;
}

/** The conversation a reply to `run` continues, named by the turn it follows. */
export function replyTargetOf(run: RunView): ReplyTarget {
  return { taskId: run.taskId, runId: run.runId, label: turnTitle(run) };
}

/**
 * One picked element: what goes to Atd (read when it was picked), and the element itself, held
 * weakly, so a page that removes it is not kept from freeing it.
 */
interface Picked {
  element: WeakRef<Element>;
  data: PickedElement;
  windows?: WindowsPick;
}

/**
 * What goes with the in-page ask besides its text: the conversation it replies to (the reply chip;
 * removing it starts a new task instead), the page (its URL and title: the page chip) and the
 * elements picked on it (a chip each). Elements are part of the page, so picking one includes the
 * page again, and leaving the page out drops them. The chips scroll in the composer's meta row.
 */
export class AskContext {
  includePage = true;
  /** The conversation the request continues; null starts a new task. */
  reply: ReplyTarget | null = null;
  private picked: Picked[] = [];
  private host = '';
  private readonly strip: ChipStrip;
  private readonly events: ContextEvents;
  private readonly policy: PlatformPolicy;

  constructor(
    strip: ChipStrip,
    events: ContextEvents,
    policy: PlatformPolicy = getPlatformPolicy(),
  ) {
    this.strip = strip;
    this.events = events;
    this.policy = policy;
  }

  /** Shows the page as `host` (the tab's site). */
  setHost(host: string): void {
    this.host = host;
    this.render();
  }

  get full(): boolean {
    if (!this.policy.bindElementPicksToDocument) return this.picked.length >= MAX_ELEMENTS;
    const page = currentPageSelection();
    return (
      this.picked.filter(
        ({ windows }) => windows !== undefined && sameWindowsPickPage(windows, document, page),
      ).length >= MAX_ELEMENTS
    );
  }

  has(element: Element): boolean {
    return this.picked.some((entry) => entry.element.deref() === element);
  }

  /** Adds a picked element (never twice, at most `MAX_ELEMENTS`), and the page with it. */
  add(element: Element, inspected: InspectedElement): void {
    const windows = 'initial' in inspected ? inspected : undefined;
    if (this.policy.bindElementPicksToDocument) {
      const page = currentPageSelection();
      if (
        windows === undefined ||
        windows.node.deref() !== element ||
        !sameWindowsPickPage(windows, document, page)
      )
        return;
      this.picked = this.picked.filter(
        (entry) =>
          entry.windows !== undefined && sameWindowsPickPage(entry.windows, document, page),
      );
    }
    const data = 'initial' in inspected ? inspected.initial : inspected;
    // A bound freshly picked element may occupy a different element's old path.
    const twice =
      windows === undefined && this.picked.some((entry) => entry.data.selector === data.selector);
    if (this.full || twice || this.has(element)) return;
    this.picked.push({
      element: new WeakRef(element),
      data,
      ...(windows === undefined ? {} : { windows }),
    });
    this.includePage = true;
    this.render('last');
  }

  /** The elements that go with the request: only together with the page. */
  elements(): PickedElement[] {
    if (!this.includePage) return [];
    if (!this.policy.bindElementPicksToDocument) return this.picked.map((entry) => entry.data);
    const page = currentPageSelection();
    const picked: Picked[] = [];
    const selectors = new Set<string>();
    for (const entry of this.picked) {
      if (entry.windows === undefined) continue;
      const data = readWindowsPick(entry.windows, document, page);
      if (data === null || selectors.has(data.selector)) continue;
      selectors.add(data.selector);
      picked.push({ ...entry, data });
    }
    if (picked.length !== this.picked.length) {
      this.picked = picked;
      this.events.highlight(null);
      this.render();
    }
    return picked.map((entry) => entry.data);
  }

  setReply(reply: ReplyTarget | null): void {
    this.reply = reply;
    this.render(reply ? 'start' : undefined);
  }

  /** After Atd took the request: a new task, with the page again and no elements. */
  reset(): void {
    this.includePage = true;
    this.reply = null;
    this.drop();
    this.render('start');
  }

  render(reveal?: 'start' | 'last'): void {
    const chips: HTMLElement[] = [];
    if (this.reply) {
      const { label } = this.reply;
      const node = chip(label, Reply, t('ask.removeReply'), 'reply', () =>
        this.change(() => (this.reply = null)),
      );
      node.classList.add('reply');
      node.title = t('ask.replyingTo', { label });
      chips.push(node);
    }
    if (this.includePage) {
      if (this.host) {
        const leave = () => {
          this.includePage = false;
          this.drop();
        };
        chips.push(chip(this.host, Globe, t('ask.removePage'), 'page', () => this.change(leave)));
      }
      for (const entry of this.picked) chips.push(this.elementChip(entry));
    } else if (this.host) {
      const label = t('ask.addPage');
      chips.push(
        h(
          'button',
          {
            class: 'ask-chip add',
            attrs: { type: 'button', title: label, 'data-act': 'page' },
            on: { click: () => this.change(() => (this.includePage = true)) },
          },
          createElement(Plus, iconAttrs(12)),
          h('span', { class: 'name' }, label),
        ),
      );
    }
    this.strip.replace(chips, reveal === 'last' ? chips.at(-1) : reveal);
  }

  /** A picked element's chip: hovering or focusing it marks its element on the page again. */
  private elementChip(entry: Picked): HTMLElement {
    const { label } = entry.data;
    const remove = () => {
      this.picked = this.picked.filter((other) => other !== entry);
      this.events.highlight(null);
    };
    const node = chip(label, SquareMousePointer, t('ask.removeElement', { label }), 'element', () =>
      this.change(remove),
    );
    node.classList.add('element');
    const show = () => this.events.highlight(entry.element.deref() ?? null);
    const hide = () => this.events.highlight(null);
    node.addEventListener('mouseenter', show);
    node.addEventListener('mouseleave', hide);
    node.addEventListener('focusin', show);
    node.addEventListener('focusout', hide);
    return node;
  }

  private drop(): void {
    this.picked = [];
    this.events.highlight(null);
  }

  private change(apply: () => void): void {
    apply();
    this.render();
    this.events.changed();
  }
}

/** A removable chip: its icon and name (the full name on hover), then its remove button. */
function chip(
  label: string,
  icon: IconNode,
  removeLabel: string,
  act: string,
  remove: () => void,
): HTMLElement {
  return h(
    'span',
    { class: 'ask-chip', attrs: { title: label } },
    createElement(icon, iconAttrs(12)),
    h('span', { class: 'name' }, label),
    h(
      'button',
      {
        class: 'x',
        attrs: { type: 'button', 'aria-label': removeLabel, title: removeLabel, 'data-act': act },
        on: { click: remove },
      },
      createElement(X, iconAttrs(12)),
    ),
  );
}
