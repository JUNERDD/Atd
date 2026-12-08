// This page receives a presentation for one native window. The only command it can send
// identifies a button from the current presentation. No URL or service credential enters it.
import {
  getOverlayBridge,
  isEdgeSide,
  isOverlayMessage,
  resolveLabels,
  type CardMessage,
  type EdgeSide,
  type OverlayBridge,
} from './contract.ts';
import { layoutFooter, renderFooterButtons } from './footer.ts';
import { isMediaReady, renderMedia, renderReview, renderTaskRows } from './modes.ts';

interface SurfaceDom {
  readonly title: HTMLElement;
  readonly content: HTMLElement;
  readonly body: HTMLElement;
  readonly review: HTMLElement;
  readonly answer: HTMLElement;
  readonly groups: HTMLElement;
  readonly footer: HTMLElement;
  readonly dismiss: HTMLButtonElement;
  readonly reply: HTMLInputElement;
  readonly grip: HTMLButtonElement;
  readonly media: HTMLElement;
}

interface SurfaceState {
  submitIndex: number;
  generation: number;
  identity: string;
  cancelIndex: number;
  source: string;
  follow: boolean;
  focusOwned: boolean;
  buttons: HTMLButtonElement[];
  current: CardMessage | undefined;
}

function isComposingKey(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

function queryDom(): SurfaceDom | null {
  const title = document.querySelector<HTMLElement>('#title');
  const content = document.querySelector<HTMLElement>('#content');
  const body = document.querySelector<HTMLElement>('#body');
  const review = document.querySelector<HTMLElement>('#review');
  const answer = document.querySelector<HTMLElement>('#answer');
  const groups = document.querySelector<HTMLElement>('#groups');
  const footer = document.querySelector<HTMLElement>('footer');
  const dismiss = document.querySelector<HTMLButtonElement>('#dismiss');
  const reply = document.querySelector<HTMLInputElement>('#reply');
  const grip = document.querySelector<HTMLButtonElement>('#grip');
  const media = document.querySelector<HTMLElement>('#media');
  if (
    !title ||
    !content ||
    !body ||
    !review ||
    !answer ||
    !groups ||
    !footer ||
    !dismiss ||
    !reply ||
    !grip ||
    !media
  ) {
    return null;
  }
  return { title, content, body, review, answer, groups, footer, dismiss, reply, grip, media };
}

function applyAppearance(appearance: {
  readonly dark?: boolean | undefined;
  readonly opaque?: boolean | undefined;
  readonly edgeSide?: EdgeSide | null | undefined;
}): void {
  document.documentElement.style.colorScheme = appearance.dark ? 'dark' : 'light';
  document.body.toggleAttribute('data-opaque', Boolean(appearance.opaque));
  document.body.dataset.side = appearance.edgeSide ?? '';
}

function applyPreferences(card: CardMessage): void {
  document.body.toggleAttribute('data-working-glow', card.working === true && card.glow !== false);
}

export function mountSurface(bridge: OverlayBridge, dom: SurfaceDom): void {
  const state: SurfaceState = {
    submitIndex: -1,
    generation: 0,
    identity: '',
    cancelIndex: -1,
    source: '',
    follow: false,
    focusOwned: false,
    buttons: [],
    current: undefined,
  };

  function updateScrollEdges(): void {
    const top = dom.content.scrollTop > 1;
    const bottom = dom.content.scrollTop + dom.content.clientHeight < dom.content.scrollHeight - 1;
    dom.content.classList.toggle('fade', top || bottom);
    dom.content.style.setProperty('--top', top ? '12px' : '0px');
    dom.content.style.setProperty('--bottom', bottom ? '12px' : '0px');
  }

  function select(event: Event, revision: number, index: number): void {
    if (
      event.isTrusted &&
      revision === state.generation &&
      Number.isSafeInteger(index) &&
      index >= 0
    ) {
      state.focusOwned = false;
      const includesDraft =
        index === state.submitIndex || Boolean(state.current?.draftActions?.includes(index));
      bridge.postMessage(
        includesDraft
          ? { generation: state.generation, index, text: dom.reply.value }
          : { generation: state.generation, index },
      );
    }
  }

  function paint(revision: number): void {
    if (state.follow) dom.content.scrollTop = dom.content.scrollHeight;
    updateScrollEdges();
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (state.generation !== revision) return;
        if (state.current?.media && !isMediaReady(dom.media)) return;
        bridge.postMessage({ painted: revision });
      }),
    );
  }

  function renderAnswer(): void {
    if (!state.current) return;
    if (dom.answer.dataset.ready === 'true') {
      dom.answer.dispatchEvent(
        new CustomEvent('render-answer', {
          detail: {
            text: state.source,
            generation: state.generation,
            formatted: state.current.formatAnswer !== false,
          },
        }),
      );
    } else {
      dom.answer.textContent = state.source;
      paint(state.generation);
    }
  }

  function presentCard(data: CardMessage): void {
    const fresh = state.identity !== data.identity;
    state.follow =
      !fresh &&
      data.markdown === true &&
      data.append === true &&
      dom.content.scrollTop + dom.content.clientHeight >= dom.content.scrollHeight - 2;
    if (fresh) dom.content.scrollTop = 0;

    state.identity = data.identity;
    state.generation = data.generation;
    state.current = { ...data };
    if (!data.append) state.source = '';
    state.submitIndex = data.input?.submitIndex ?? -1;

    if (fresh || !data.input) {
      state.focusOwned = false;
      dom.reply.value = '';
    }
    dom.reply.hidden = !data.input;
    dom.reply.placeholder = data.input?.placeholder ?? '';
    dom.reply.setAttribute('aria-label', dom.reply.placeholder);

    const labels = resolveLabels(data.labels);
    document.body.toggleAttribute('data-edge', Boolean(data.edge));
    document.body.dataset.miniMode = data.miniMode ?? '';
    dom.grip.hidden = !data.edgeSide || !data.edge || data.buttons.length < 2;
    dom.grip.setAttribute('aria-label', labels.moveMiniPanel);

    renderMedia(dom.media, data, fresh, {
      isCurrentGeneration: (revision) => state.generation === revision,
      onReady: paint,
      onFailed: (revision) => bridge.postMessage({ mediaFailed: revision }),
    });

    document.documentElement.lang = data.language;
    applyAppearance(data);
    applyPreferences(state.current);
    document.body.toggleAttribute('data-compact', Boolean(data.compact));
    document.body.toggleAttribute('data-answer', Boolean(data.markdown));
    dom.title.textContent = data.title;
    dom.body.textContent = data.body;

    renderReview(dom.review, data);
    dom.answer.hidden = !data.markdown || Boolean(data.review?.changes?.length);
    const grouped = renderTaskRows(dom.groups, data, select);
    dom.content.hidden =
      !data.markdown && !data.body && !grouped.size && !data.media && dom.review.hidden;

    const rendered = renderFooterButtons(data, dom.dismiss, grouped, select);
    state.buttons = rendered.buttons;
    state.cancelIndex = rendered.cancelIndex;
    layoutFooter(dom.footer, state.current, state.buttons);
    if (!data.markdown) paint(state.generation);
  }

  function releaseFocus(): void {
    if (!state.focusOwned) return;
    state.focusOwned = false;
    bridge.postMessage({ generation: state.generation, focus: false });
  }

  dom.grip.addEventListener('pointerdown', (event) => {
    if (event.isTrusted && event.button === 0 && state.current?.edgeSide) {
      bridge.postMessage({ kind: 'edgeDrag', generation: state.generation });
    }
  });
  dom.reply.addEventListener('pointerdown', (event) => {
    if (event.isTrusted) {
      state.focusOwned = true;
      bridge.postMessage({ generation: state.generation, focus: true });
    }
  });
  dom.reply.addEventListener('focus', () => {
    if (state.current?.input) state.focusOwned = true;
  });
  document.addEventListener('focusout', (event) => {
    if (!dom.title.isConnected || !state.focusOwned) return;
    const next = event.relatedTarget;
    if (
      next instanceof Node &&
      document.contains(next) &&
      next !== document.body &&
      next !== document.documentElement
    ) {
      return;
    }
    releaseFocus();
  });
  window.addEventListener('blur', () => {
    if (dom.title.isConnected) releaseFocus();
  });
  dom.reply.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !isComposingKey(event)) {
      select(event, state.generation, state.submitIndex);
    }
  });

  new ResizeObserver(updateScrollEdges).observe(dom.content);
  dom.content.addEventListener('scroll', updateScrollEdges, { passive: true });
  document.addEventListener('keydown', (event) => {
    if (dom.title.isConnected && event.key === 'Escape' && !isComposingKey(event)) {
      select(event, state.generation, state.cancelIndex);
    }
  });

  dom.answer.addEventListener('answer-painted', (event) => {
    if (
      event instanceof CustomEvent &&
      event.detail === state.generation &&
      state.current?.markdown
    ) {
      paint(state.generation);
    }
  });

  let previousWidth = 0;
  new ResizeObserver(() => {
    if (dom.footer.clientWidth !== previousWidth) {
      previousWidth = dom.footer.clientWidth;
      layoutFooter(dom.footer, state.current, state.buttons);
    }
  }).observe(dom.footer);

  bridge.addEventListener('message', (event) => {
    const raw: unknown = event instanceof MessageEvent ? event.data : undefined;
    if (!isOverlayMessage(raw)) return;
    switch (raw.kind) {
      case 'preferences':
        if (state.current && raw.generation === state.generation) {
          state.current.glow = raw.preferences.glow;
          state.current.formatAnswer = raw.preferences.formatAnswer;
          applyPreferences(state.current);
          if (state.current.markdown) renderAnswer();
        }
        return;
      case 'appearance':
        if (state.current && raw.generation === state.generation) {
          state.current.dark = raw.appearance.dark;
          state.current.opaque = raw.appearance.opaque;
          if (isEdgeSide(raw.appearance.edgeSide)) {
            state.current.edgeSide = raw.appearance.edgeSide;
          }
          applyAppearance(state.current);
          updateScrollEdges();
        }
        return;
      case 'chunk':
        if (!state.current?.markdown || raw.generation !== state.generation) return;
        state.source += raw.chunk;
        if (raw.end) renderAnswer();
        return;
      case 'card':
        presentCard(raw);
    }
  });

  bridge.postMessage({ ready: true });
}

const bridge = getOverlayBridge();
const dom = queryDom();
if (bridge && dom) mountSurface(bridge, dom);
