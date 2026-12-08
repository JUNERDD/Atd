import { CircleCheck, CircleStop, TriangleAlert, createElement } from 'lucide';
import { turnTitle, type ReplyView, type SurfaceRun } from '../../messages/views.ts';
import type { RichBlock, RichInline, RichListItem } from '../../rich-text/tree.ts';
import { h, iconAttrs } from '../dom.ts';
import { t } from '../i18n.ts';
import { atdMark } from '../mark.ts';
import {
  copyButton,
  dismissButton,
  openButton,
  replyButton,
  saveButton,
  stopButton,
} from './buttons.ts';
import { card, note } from './card.ts';
import type { RunRender } from './intents.ts';
import { pagerNode } from './pager.ts';
import { wireReplyKeys } from './reply-keys.ts';
import { scrollArea } from './scroll-area.ts';

/** How close to its end (px) a reply still counts as read to the end while it grows. */
const AT_END = 4;

/**
 * The body the person reads (a reply's text, or an earlier turn's note) names itself as a control
 * does (`data-act`), so focus on it moves to the new body when the card is built again: paging,
 * or the answer taking the place of the reply being written. Its part stays its turn's own.
 */
const READ_ACT = 'replyBody';

/**
 * A run started from this extension ends with its reply here, under the request it answers,
 * rendered from the tree the service worker parsed (`rich-text/`), clipped when the shell clipped
 * it; Copy copies its Markdown, and Reply continues the conversation in the in-page ask. A long
 * reply scrolls within the card (`scroll-area.ts`). Its body is the card's part for that turn, so
 * a change in place keeps where the person had scrolled to (`parts.ts`).
 *
 * Once replied to, the conversation's turns page in the card (`pager.ts`): each shows its own
 * request and reply, or how it ended without one, and opens at its top. The footer stays as it is
 * while the card pages, Copy copying the turn shown; Reply still continues the conversation, and
 * Dismiss still dismisses its latest turn. Its keys work while focus is on it (`reply-keys.ts`).
 */
export function replyCard(ctx: RunRender): HTMLElement {
  const turn = ctx.turns[ctx.page] ?? ctx.run;
  const node = card(
    turnGlyph(turn),
    turnTitle(turn),
    turn.result ? replyBody(turn.runId, turn.result).parts : [endedNote(turn)],
    {
      actions: [
        copyButton(ctx, turn),
        openButton(ctx),
        ...(ctx.policy.supportsHudFollowUp ? [saveButton(ctx)] : []),
        replyButton(ctx, 'card'),
      ],
      pager: ctx.turns.length > 1 ? pagerNode(ctx) : null,
    },
    dismissButton(ctx, true),
    true,
  );
  // Where a focused control goes away under a re-render, the card keeps focus, and its keys with it.
  node.tabIndex = -1;
  wireReplyKeys(node, ctx, turn);
  return node;
}

/** A turn's glyph by how it ended, as its row would show it: Stop, a failure, or done. */
function turnGlyph(turn: SurfaceRun): Element {
  if (turn.status === 'stopped') return createElement(CircleStop, iconAttrs(16));
  if (turn.status === 'failed') return createElement(TriangleAlert, iconAttrs(16, 'attn'));
  return createElement(CircleCheck, iconAttrs(16, 'ok'));
}

/**
 * What an earlier turn that ended without a reply shows instead, as the panel says it. It takes
 * focus as a reply's body does (`READ_ACT`), so paging onto it keeps the card's keys, and like the
 * body it is no drag handle (`data-control`, `drag.ts`), so a click on it focuses it.
 */
function endedNote(turn: SurfaceRun): HTMLElement {
  // A turn of the past: never announced as an alert when the card pages onto it.
  const text =
    turn.status === 'failed'
      ? turn.problem?.message || t('hud.failed')
      : turn.status === 'stopped'
        ? t('hud.stopped')
        : t('hud.done');
  const node = note(text);
  node.tabIndex = 0;
  node.dataset.act = READ_ACT;
  node.dataset.control = '';
  return node;
}

/**
 * The card of a reply the run is writing (`state: 'writing'`): one card while the run writes and
 * nothing else on it changes, its text replaced in place as more arrives. The card arrives out of
 * the run's row as any card does; the stage then follows its growth on the in-place spring with
 * the text at its own size, as the island's answer streaming in grows (`stage.ts`,
 * `StageContent.streams`), where a new card at every update would cross the whole reply over and a
 * card scaled with its glass would swell at every line. It shares the finished card's scene and
 * body, so the answer takes its place in place: the text stays where it was read, and only the
 * glyph and the actions cross over. While the person has not scrolled up from its end, the end
 * stays in view as the text grows. The card is busy (`aria-busy`) until then, so a screen reader
 * reads the answer once rather than every update.
 */
export class WritingReply {
  private shown: {
    key: string;
    node: HTMLElement;
    viewport: HTMLElement;
    content: HTMLElement;
    text: string;
  } | null = null;

  card(ctx: RunRender, reply: ReplyView): HTMLElement {
    // A change of anything but the text (a newly clipped reply) builds the card again.
    const key = JSON.stringify([ctx.run.runId, turnTitle(ctx.run), reply.clipped]);
    if (this.shown?.key !== key) {
      const body = replyBody(ctx.run.runId, reply);
      const node = card(
        atdMark(16),
        turnTitle(ctx.run),
        body.parts,
        { stop: stopButton(ctx, 'card') },
        null,
        true,
      );
      node.setAttribute('aria-busy', 'true');
      this.shown = { key, node, ...body, text: reply.text };
      return node;
    }
    const shown = this.shown;
    if (shown.text !== reply.text) {
      const { viewport, content } = shown;
      const read = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= AT_END;
      content.replaceChildren(...reply.blocks.map(blockNode));
      if (read) viewport.scrollTop = viewport.scrollHeight;
      shown.text = reply.text;
    }
    return shown.node;
  }
}

/**
 * Turn `runId`'s reply as a card's body: its text in a scroll area, then the note when the shell
 * clipped it. The body is a part of its own per turn: the reply being written and its answer share
 * it, while paging to another turn crosses one over to the other.
 */
function replyBody(
  runId: string,
  reply: ReplyView,
): {
  parts: HTMLElement[];
  viewport: HTMLElement;
  content: HTMLElement;
} {
  const content = h('div', { class: 'rt' }, ...reply.blocks.map(blockNode));
  const viewport = h(
    'div',
    {
      class: 'hud-reply scroll-viewport',
      attrs: { tabindex: 0, 'data-part': `body:${runId}`, 'data-act': READ_ACT },
    },
    content,
  );
  const parts = [scrollArea(viewport, content)];
  if (reply.clipped) parts.push(note(t('hud.clipped')));
  return { parts, viewport, content };
}

/*
 * The tree as DOM: elements and text nodes only (`h`), never HTML parsing, so nothing of the
 * reply can become markup or load anything. Links open in a new tab and name where they go.
 */

function blockNode(block: RichBlock): HTMLElement {
  switch (block.type) {
    case 'paragraph':
      return h('p', {}, ...block.children.map(inlineNode));
    case 'heading':
      return h(`h${block.level}` as const, {}, ...block.children.map(inlineNode));
    case 'codeBlock':
      return h('pre', {}, h('code', {}, block.text));
    case 'list':
      return h(
        block.ordered ? 'ol' : 'ul',
        { attrs: { start: block.ordered && block.start !== 1 ? block.start : undefined } },
        ...block.items.map(itemNode),
      );
    case 'quote':
      return h('blockquote', {}, ...block.children.map(blockNode));
    case 'rule':
      return h('hr');
    case 'table':
      return tableNode(block);
  }
}

/** Names a task's box by its item's text, within the HUD's shadow root. */
let tasks = 0;

/** A task item puts its read-only box, a disabled checkbox, before its content. */
function itemNode(item: RichListItem): HTMLElement {
  const blocks = item.children.map(blockNode);
  if (item.checked === null) return h('li', {}, ...blocks);
  const id = `rt-task-${++tasks}`;
  const box = h('input', {
    class: 'rt-check',
    attrs: { type: 'checkbox', disabled: true, 'aria-labelledby': id },
  });
  box.checked = item.checked;
  return h(
    'li',
    { class: 'rt-task' },
    box,
    h('div', { class: 'rt-task-body', attrs: { id } }, ...blocks),
  );
}

function tableNode(block: Extract<RichBlock, { type: 'table' }>): HTMLElement {
  const row = (tag: 'th' | 'td', cells: readonly RichInline[][]) =>
    h(
      'tr',
      {},
      ...cells.map((cell, index) =>
        h(
          tag,
          { attrs: { 'data-align': block.align[index] ?? undefined } },
          ...cell.map(inlineNode),
        ),
      ),
    );
  return h(
    'table',
    {},
    h('thead', {}, row('th', block.head)),
    h('tbody', {}, ...block.rows.map((cells) => row('td', cells))),
  );
}

function inlineNode(node: RichInline): Node | string {
  switch (node.type) {
    case 'text':
      return node.text;
    case 'strong':
    case 'em':
    case 'del':
      return h(node.type, {}, ...node.children.map(inlineNode));
    case 'code':
      return h('code', {}, node.text);
    case 'link':
      return h(
        'a',
        {
          attrs: {
            href: node.href,
            target: '_blank',
            rel: 'noopener noreferrer',
            title: node.href,
          },
        },
        ...node.children.map(inlineNode),
      );
    case 'br':
      return h('br');
  }
}
