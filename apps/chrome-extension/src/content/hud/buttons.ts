import {
  ArrowUpRight,
  Check,
  CircleStop,
  Copy,
  type IconNode,
  Reply,
  RotateCcw,
  Square,
  X,
  Zap,
  createElement,
} from 'lucide';
import type { SurfaceRun } from '../../messages/views.ts';
import { gbtn, iconAttrs } from '../dom.ts';
import { t } from '../i18n.ts';
import type { RunRender } from './intents.ts';
import { replyKeysFor } from './reply-keys.ts';

/** Lucide's circle-stop with its square filled: the product's round stop button, drawn small. */
const STOP_IN_CIRCLE: IconNode = CircleStop.map(([tag, attrs]): IconNode[number] => [
  tag,
  tag === 'rect' ? { ...attrs, fill: 'currentColor' } : attrs,
]);

/**
 * Stop. A row shows Atd's stop glyph: Lucide Square at 12 px, filled (the product's
 * `<Square className="size-3 fill-current" />`). A card shows Stop beside its answers, where a
 * bare filled square beside a label would read as a checked checkbox, so there the square sits in
 * its circle, as the product's round stop button draws it.
 */
export function stopButton(ctx: RunRender, place: 'row' | 'card' = 'row'): HTMLButtonElement {
  return gbtn({
    act: 'stop',
    label: t('hud.stop'),
    icon:
      place === 'row'
        ? createElement(Square, { ...iconAttrs(12), fill: 'currentColor' })
        : createElement(STOP_IN_CIRCLE, iconAttrs(14)),
    onClick: () => ctx.intent({ kind: 'stop' }),
  });
}

/**
 * Open in Atd (or Answer in Atd). Its label alone at full width; compacted (`compact.ts`), it is
 * the island's arrow icon (`IslandResultFooter`), drawn only then (`compact-only`).
 */
export function openButton(ctx: RunRender, label = t('hud.openInAtd')): HTMLButtonElement {
  return gbtn({
    act: 'open',
    label,
    icon: createElement(ArrowUpRight, iconAttrs(15, 'compact-only')),
    disabled: !ctx.reachable,
    onClick: () => ctx.intent({ kind: 'open' }),
  });
}

/**
 * Save as automation; once sent it says so, without claiming the automation exists yet. A request
 * that did not reach Atd says that instead and may be sent again. It needs Atd and its service.
 */
export function saveButton(ctx: RunRender): HTMLButtonElement {
  if (ctx.followUp === 'sent') {
    return gbtn({
      act: 'save',
      label: t('hud.sentToAtd'),
      icon: createElement(Check, iconAttrs(14)),
      disabled: true,
      onClick: () => {},
    });
  }
  const failed = ctx.followUp === 'failed';
  return gbtn({
    act: 'save',
    label: failed ? t('hud.saveFailed') : t('hud.saveAutomation'),
    icon: failed
      ? createElement(RotateCcw, iconAttrs(14, 'attn'))
      : createElement(Zap, iconAttrs(14)),
    disabled: !ctx.ready,
    onClick: () => ctx.intent({ kind: 'saveAutomation' }),
  });
}

/**
 * Reply: the in-page ask opens to continue the run's conversation. It opens whatever the
 * connection, as the ask does, and says there why Atd cannot take the reply yet. On a reply card it
 * is the primary action (`solid`); a row keeps it beside the others.
 */
export function replyButton(ctx: RunRender, place: 'row' | 'card' = 'row'): HTMLButtonElement {
  return gbtn({
    act: 'reply',
    ...(place === 'card' ? { variant: 'solid' } : {}),
    label: t('hud.reply'),
    icon: createElement(Reply, iconAttrs(14)),
    onClick: () => ctx.intent({ kind: 'reply' }),
  });
}

/**
 * Copy: `turn`'s reply, the one the card shows. A turn that ended without one leaves it unavailable
 * where it stands, so the footer does not move as the card pages through the conversation, and
 * focus on it stays (`unavailable`).
 */
export function copyButton(ctx: RunRender, turn: SurfaceRun): HTMLButtonElement {
  const reply = turn.result;
  return gbtn({
    act: 'copy',
    label: ctx.copied ? t('common.copied') : t('common.copy'),
    icon: createElement(ctx.copied ? Check : Copy, iconAttrs(13)),
    keys: replyKeysFor(ctx.policy).copy,
    unavailable: !reply,
    onClick: () => {
      if (reply) ctx.intent({ kind: 'copy', text: reply.text, turn });
    },
  });
}

/** Dismiss; on a card that takes Esc for it (`reply-keys.ts`), its tooltip names the key. */
export function dismissButton(ctx: RunRender, onEsc = false): HTMLButtonElement {
  return gbtn({
    act: 'dismiss',
    variant: 'icon',
    label: t('common.dismiss'),
    icon: createElement(X, iconAttrs(15)),
    ...(onEsc ? { keys: replyKeysFor(ctx.policy).dismiss } : {}),
    onClick: () => ctx.intent({ kind: 'dismiss' }),
  });
}
