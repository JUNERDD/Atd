import type { SurfaceRun } from '../../messages/views.ts';
import type { PlatformPolicy } from '../../platform.ts';
import { replyKeys, replyShortcut } from './shortcuts.ts';
import type { RunRender } from './intents.ts';

/**
 * The reply card's shortcuts, as the island's answer card takes them, named in its controls'
 * tooltips. They work while focus is on the card (a click on it, or Tab), never from the page.
 */
export function replyKeysFor(policy: PlatformPolicy) {
  return replyKeys(policy.useControlShortcuts);
}

/**
 * Whether text is selected inside the HUD (its shadow root, which `card` is in). A selection left on
 * the page does not count: with focus on the card, the copy shortcut belongs to the card.
 */
function selectsInHud(card: HTMLElement): boolean {
  const root = card.getRootNode();
  return root instanceof ShadowRoot && root.getSelection?.()?.type === 'Range';
}

/**
 * The reply `card`'s keys, `turn` being the one it shows. While its pager shows, the page keys
 * are the pager's even at an end, as they are also Chrome's Back and Forward, which would take the
 * person away from the page under the card. The copy shortcut copies the text selected in the HUD, as anywhere;
 * with none it copies the answer shown, as Copy does. Esc dismisses the card. Matched by the key's
 * character, so they follow the keyboard layout, and never while an input method composes.
 */
export function wireReplyKeys(card: HTMLElement, ctx: RunRender, turn: SurfaceRun): void {
  card.addEventListener('keydown', (event) => {
    const shortcut = replyShortcut(event, ctx.policy.useControlShortcuts);
    if (shortcut === 'dismiss') {
      event.preventDefault();
      return ctx.intent({ kind: 'dismiss' });
    }
    if (shortcut === 'previous' || shortcut === 'next') {
      const step = shortcut === 'previous' ? -1 : 1;
      if (ctx.turns.length < 2) return;
      event.preventDefault();
      const target = ctx.turns[ctx.page + step];
      if (target) ctx.intent({ kind: 'page', runId: target.runId });
      return;
    }
    if (shortcut !== 'copy' || !turn.result) return;
    if (selectsInHud(card)) return;
    event.preventDefault();
    ctx.intent({ kind: 'copy', text: turn.result.text, turn });
  });
}
