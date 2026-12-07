import { ChevronLeft, ChevronRight, type IconNode, createElement } from 'lucide';
import type { SurfaceRun } from '../../messages/views.ts';
import { gbtn, h, iconAttrs } from '../dom.ts';
import { t } from '../i18n.ts';
import type { RunRender } from './intents.ts';
import { replyKeysFor } from './reply-keys.ts';

/**
 * Which turn of the conversation the reply card shows, as the island's pager pages through a
 * command's versions: the latest, until the person pages to another; that one until they page
 * again, and a new latest turn shows itself. A turn is held by name, so one the shell forgets
 * meanwhile does not move the card to another.
 */
export class TurnPages {
  private paged: { latest: string; runId: string } | null = null;

  /** The index in `turns` (oldest first, latest last) of the turn the card shows. */
  shown(turns: readonly SurfaceRun[]): number {
    const last = Math.max(turns.length - 1, 0);
    const paged = this.paged;
    if (!paged || turns[last]?.runId !== paged.latest) return last;
    const at = turns.findIndex((turn) => turn.runId === paged.runId);
    return at === -1 ? last : at;
  }

  /** The person paged to `runId` in the conversation whose latest turn is `latest`. */
  show(latest: string, runId: string): void {
    this.paged = { latest, runId };
  }
}

/**
 * The reply card's pager, in its head while the conversation has more than one turn: the island's
 * version pager (`IslandReviewCard`), 24 px arrows flush against "2 / 3". An arrow at its end
 * looks disabled and does nothing, but keeps focus (`unavailable`), so the keys still page back.
 * The count is one part (`data-part`), so paging crosses it over in place; the group names the
 * page to assistive technology instead.
 */
export function pagerNode(ctx: RunRender): HTMLElement {
  const { turns, page } = ctx;
  const arrow = (
    act: string,
    icon: IconNode,
    label: string,
    keys: { label: string; aria: string },
    to: number,
  ) => {
    const target = turns[to];
    const button = gbtn({
      act,
      variant: 'icon',
      label,
      icon: createElement(icon, iconAttrs(14)),
      keys,
      unavailable: !target,
      onClick: () => {
        if (target) ctx.intent({ kind: 'page', runId: target.runId });
      },
    });
    button.classList.add('hud-pager-arrow');
    return button;
  };
  const keys = replyKeysFor(ctx.policy);
  const numbers = { page: page + 1, pages: turns.length };
  return h(
    'div',
    { class: 'hud-pager', attrs: { role: 'group', 'aria-label': t('hud.pager', numbers) } },
    arrow('pagePrevious', ChevronLeft, t('hud.previousAnswer'), keys.previous, page - 1),
    h(
      'span',
      { class: 'hud-pager-count', attrs: { 'data-part': 'page', 'aria-hidden': 'true' } },
      t('hud.page', numbers),
    ),
    arrow('pageNext', ChevronRight, t('hud.nextAnswer'), keys.next, page + 1),
  );
}
