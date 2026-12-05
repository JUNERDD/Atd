import { pageStrip, scrollStripWheel, stripEdges, stripRevealLeft } from '@atd/ui/lib/strip-scroll';
import { ChevronLeft, ChevronRight, createElement } from 'lucide';
import { h, iconAttrs } from '../dom.ts';
import { t } from '../i18n.ts';
import { signal } from '../lifetime.ts';
import { reducedMotion } from '../motion.ts';

/** Fade geometry from ask.css. The wider fade gives way to the chip's label on narrow strips. */
const EDGE_PX = 48;
const NARROW_EDGE_PX = 24;
const CHIP_LIMIT_PX = 220;

/** The context chips' scroller and its paging chevrons. The HUD can detach and reuse it. */
export class ChipStrip {
  readonly node: HTMLDivElement;
  private readonly items = h('div', { class: 'ask-strip-items', attrs: { 'data-control': true } });
  private readonly track = h('div', { class: 'ask-strip-track' }, this.items);
  private readonly back = this.nav(-1);
  private readonly forward = this.nav(1);
  private observer: ResizeObserver | null = null;

  constructor() {
    this.node = h(
      'div',
      { class: 'ask-strip', attrs: { dir: 'ltr' } },
      this.track,
      this.back,
      this.forward,
    );
    this.track.addEventListener('scroll', () => this.mark(), { passive: true });
    this.track.addEventListener(
      'wheel',
      (event) => {
        if (!event.ctrlKey && !event.metaKey) scrollStripWheel(this.track, event);
      },
      { passive: false },
    );
    this.track.addEventListener('focusin', () => this.revealFocused());
    signal.addEventListener('abort', () => this.observer?.disconnect(), { once: true });
  }

  /** Called once the composer is laid out. The observer disconnects when its face leaves. */
  show(): void {
    this.mark();
    if (this.observer || !this.node.isConnected) return;
    this.observer = new ResizeObserver(() => {
      if (!this.node.isConnected) {
        this.observer?.disconnect();
        this.observer = null;
        return;
      }
      this.revealFocused();
      this.mark();
    });
    this.observer.observe(this.track);
    this.observer.observe(this.items);
  }

  replace(chips: HTMLElement[], reveal: HTMLElement | 'start' | undefined): void {
    this.items.replaceChildren(...chips);
    if (reveal === 'start') this.track.scrollLeft = 0;
    else if (reveal) this.reveal(reveal);
    this.mark();
  }

  relabel(): void {
    this.label(this.back, t('ask.scrollBack'));
    this.label(this.forward, t('ask.scrollForward'));
  }

  private nav(direction: -1 | 1): HTMLButtonElement {
    return h(
      'button',
      {
        class: `ask-strip-nav ${direction === -1 ? 'start' : 'end'}`,
        attrs: { type: 'button', tabindex: -1, hidden: true },
        on: {
          // Paging leaves the draft's caret where it is; Tab reveals the chip controls themselves.
          mousedown: (event) => event.preventDefault(),
          click: () => pageStrip(this.track, direction, !reducedMotion()),
        },
      },
      createElement(direction === -1 ? ChevronLeft : ChevronRight, iconAttrs(14)),
    );
  }

  private label(button: HTMLButtonElement, label: string): void {
    button.setAttribute('aria-label', label);
    button.title = label;
  }

  private revealFocused(): void {
    const root = this.track.getRootNode();
    if (!(root instanceof ShadowRoot)) return;
    const focused = root.activeElement;
    if (
      focused instanceof HTMLElement &&
      this.track.contains(focused) &&
      focused.matches(':focus-visible')
    ) {
      const chip = focused.closest<HTMLElement>('.ask-chip');
      // At very narrow widths, keep the focused action clear even if the whole chip cannot fit.
      const room = this.track.clientWidth - 2 * this.fadeWidth;
      this.reveal(chip && chip.offsetWidth <= room ? chip : focused);
    }
  }

  private get fadeWidth(): number {
    const width = this.track.clientWidth;
    return Math.min(EDGE_PX, width / 4, Math.max(NARROW_EDGE_PX, (width - CHIP_LIMIT_PX) / 2));
  }

  private reveal(chip: HTMLElement): void {
    const left = stripRevealLeft(this.track, chip, this.fadeWidth);
    if (Math.abs(this.track.scrollLeft - left) >= 1) this.track.scrollLeft = left;
  }

  private mark(): void {
    if (!this.node.isConnected) return;
    const { start, end } = stripEdges(this.track);
    this.node.toggleAttribute('data-clip-start', start);
    this.node.toggleAttribute('data-clip-end', end);
    // A blank part of a strip that fits still belongs to the HUD's drag surface.
    this.track.toggleAttribute('data-control', start || end);
    this.back.hidden = !start;
    this.forward.hidden = !end;
  }
}
