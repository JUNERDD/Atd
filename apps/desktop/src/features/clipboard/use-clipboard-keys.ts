import { useEffect, useEffectEvent } from 'react';
import { isComposingKey } from '@atd/ui/lib/ime';
import { clipboard, type Clip } from './records';
import type { CommandState } from './use-command';
import type { useHistoryPages } from './use-history-pages';

const popup = '[role=menu],[role=dialog]';

export function focusClipboardSearch() {
  // Close autofocus runs after the exit animation. Another popup may already own focus.
  if (document.activeElement?.closest(popup)) return;
  document
    .querySelector<HTMLInputElement>('input[data-search="clips"]')
    ?.focus({ preventScroll: true });
}

export function useClipboardKeys(
  history: ReturnType<typeof useHistoryPages>,
  command: CommandState,
  privacy: boolean,
  clear: () => void,
  act: (item: Clip, action: 'paste' | 'attach') => void,
) {
  const keys = useEffectEvent((e: KeyboardEvent) => {
    if (
      e.defaultPrevented ||
      !history.visible ||
      isComposingKey(e) ||
      privacy ||
      document.querySelector(popup)
    )
      return;
    const answering = !!command.request;
    const shortcut = e.metaKey || e.ctrlKey;
    if (e.key === 'Escape' || (shortcut && e.key === 'w')) {
      e.preventDefault();
      if (e.repeat) return;
      if (e.key === 'Escape' && answering) command.back();
      else if (e.key === 'Escape' && (history.query || history.filter !== 'all')) clear();
      else {
        command.clear();
        void clipboard().close();
      }
      return;
    }
    if (answering) {
      if (e.key === 'Enter' && shortcut) {
        e.preventDefault();
        if (!e.repeat) command.insert();
      }
      return;
    }
    if (
      !shortcut &&
      !e.altKey &&
      (e.key === 'ArrowDown' || e.key === 'ArrowUp') &&
      !(e.target instanceof Element && e.target.closest('[aria-haspopup]'))
    ) {
      e.preventDefault();
      history.navigate(e.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (e.key !== 'Enter' || (!shortcut && (e.altKey || !(e.target instanceof HTMLInputElement))))
      return;
    e.preventDefault();
    if (e.repeat) return;
    // Expedite a pending read, but never replay a paste against a future selection.
    if (history.pending) history.flush();
    else if (history.interactive && history.item) act(history.item, shortcut ? 'attach' : 'paste');
  });
  useEffect(() => {
    const key = (e: KeyboardEvent) => keys(e);
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, []);
}
