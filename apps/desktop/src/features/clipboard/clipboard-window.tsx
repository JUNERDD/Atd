import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isComposingKey } from '@atd/ui/lib/ime';
import { Button } from '@atd/ui/components/button';
import { TooltipProvider } from '@atd/ui/components/tooltip';
import { ClipboardList, Copy, Pin, PinOff, Plus, Trash2 } from 'lucide-react';
import { ItemMenuItem, ItemMenuSeparator } from '../../components/item-menu';
import { ToastHost } from '../../components/toast';
import { showToast } from '../../components/toast-store';
import { useAppLanguage } from '../../i18n/use-app-language';
import { onWindowVisible } from '../../window-state';
import { useAppTheme } from '../../theme/plugin-theme/apply';
import type { CallParams, CallResult } from '../../native-bridge/client';
import { useAgentCommands } from '../agent/use-agent';
import { useSettingsSnapshot } from '../settings/use-settings';
import { clipboard, createHistoryIndex, historyRows, type Clip, type Filter } from './records';
import { SearchBox } from './shared';
import { TypeFilter } from './type-filter';
import { ClipboardIssue } from './clipboard-issue';
import { ArtworkContext, useClipboardArtwork } from './artwork-cache';
import { HistoryList } from './history-list';
import { RecordPreview } from './record-preview';
import {
  AddToTask,
  ClipDock,
  CommandButton,
  MoreActions,
  QuickPasteButton,
} from './clipboard-actions';
import { CommandMenu } from './commands';
import { Commands, useCommand } from './use-command';
import { Answer, AnswerBar } from './answer';
import { useClipboardState } from './use-clipboard-state';
import { Privacy } from './privacy';
import '../providers/providers.css';
import './clipboard.css';

function startOfToday() {
  return new Date().setHours(0, 0, 0, 0);
}

export function ClipboardWindow() {
  const { t, i18n } = useTranslation('clipboard');
  const { snapshot } = useSettingsSnapshot();
  useAppLanguage(snapshot?.language);
  useAppTheme(snapshot);
  const commands = useAgentCommands();
  const { state, failed, refresh } = useClipboardState(clipboard());
  const [presentation, setPresentation] = useState(0);
  const [privacy, showPrivacy] = useState(false);
  const [query, search] = useState('');
  const [filter, filterBy] = useState<Filter>('all');
  const [selected, select] = useState('');
  const [today, setToday] = useState(startOfToday);
  const records = state?.records;
  const artwork = useClipboardArtwork(records, state?.siteIcons === true);
  const historyIndex = useMemo(() => createHistoryIndex(t), [t]);
  const items = useMemo(() => (records ?? []).map(historyIndex.project), [records, historyIndex]);
  useEffect(() => historyIndex.warm(items), [historyIndex, items]);
  const { rows, indexById } = useMemo(
    () => historyRows(items, historyIndex.fields, filter, query, today, i18n.language, t),
    [items, historyIndex, filter, query, today, i18n.language, t],
  );
  const index = indexById.get(selected) ?? 0;
  const item = rows[index]?.item;
  const busy = useRef(false);

  async function perform(work: () => Promise<CallResult<'clips.action'>>) {
    if (busy.current) return false;
    busy.current = true;
    try {
      const { outcome } = await work();
      // Mutations already invalidate the history through clips.changed.
      if (outcome === 'copied' || outcome === 'fallback')
        showToast({ kind: outcome === 'copied' ? 'info' : 'warning', text: t(outcome) });
      return true;
    } catch {
      showToast({ kind: 'error', text: t('failed') });
      await refresh();
      return false;
    } finally {
      busy.current = false;
    }
  }
  const command = useCommand((text, paste) => perform(() => clipboard().output(text, paste)));
  const answering = command.request !== null;
  function act(clip: Clip, action: CallParams<'clips.action'>['action']) {
    if (item) select(item.id);
    void perform(() => clipboard().action({ id: clip.id, action }));
  }
  function enter(clip: Clip) {
    // Return can arrive before the shell has resolved the original field.
    act(clip, 'paste');
  }
  function choose(id: string) {
    command.clear();
    select(id);
  }
  function clear() {
    search('');
    filterBy('all');
    choose('');
  }
  // Keep the history and its index warm. Reset transitory controls while hidden, including
  // portalled menus, so a new invocation never inherits a command or a previous filter.
  const visibilityChanged = useEffectEvent(() => {
    if (document.documentElement.dataset.windowVisible === 'false') {
      clear();
      showPrivacy(false);
      setPresentation((id) => id + 1);
    } else {
      setToday(startOfToday());
      document.querySelector<HTMLInputElement>('[data-search]')?.focus();
    }
  });
  useEffect(() => onWindowVisible(() => visibilityChanged()), []);
  const keys = useEffectEvent((e: KeyboardEvent) => {
    if (
      e.defaultPrevented ||
      isComposingKey(e) ||
      privacy ||
      document.querySelector('[role=menu],[role=dialog]')
    )
      return;
    const shortcut = e.metaKey || e.ctrlKey;
    if (e.key === 'Escape' || (shortcut && e.key === 'w')) {
      e.preventDefault();
      if (e.repeat) return;
      if (e.key === 'Escape' && answering) command.back();
      else if (e.key === 'Escape' && (query || filter !== 'all')) clear();
      else {
        command.clear();
        void clipboard().close();
      }
      return;
    }
    if (!item) return;
    if (e.key === 'Enter' && shortcut) {
      e.preventDefault();
      if (!e.repeat) {
        if (answering) command.insert();
        else act(item, 'attach');
      }
    } else if (!answering && !shortcut && !e.altKey) {
      if (
        (e.key === 'ArrowDown' || e.key === 'ArrowUp') &&
        !(e.target instanceof Element && e.target.closest('[aria-haspopup]'))
      ) {
        e.preventDefault();
        choose(
          rows[(index + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length]!.item.id,
        );
      }
      if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
        e.preventDefault();
        if (!e.repeat) enter(item);
      }
    }
  });
  useEffect(() => {
    const key = (e: KeyboardEvent) => keys(e);
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, []);

  const requestId = command.request?.item.id;
  const expired = requestId && !state?.records.some((row) => row.id === requestId);
  useEffect(() => {
    if (expired) command.clear();
  }, [expired, command]);

  function options(clip: Clip) {
    return (
      <>
        <ItemMenuItem onSelect={() => act(clip, 'copy')}>
          <Copy />
          {t('copy', { kind: t(`type.${clip.kind}`) })}
        </ItemMenuItem>
        <ItemMenuItem onSelect={() => act(clip, 'pin')}>
          {clip.pinned ? <PinOff /> : <Pin />}
          {clip.pinned ? t('unpin') : t('pin')}
        </ItemMenuItem>
        <ItemMenuSeparator />
        <ItemMenuItem variant="destructive" onSelect={() => act(clip, 'delete')}>
          <Trash2 />
          {t('delete')}
        </ItemMenuItem>
      </>
    );
  }
  const hasData = !!state?.records.length;
  const issue = failed ? 'read' : state?.storageError ? 'storage' : state?.denied ? 'denied' : null;
  const feedback = issue && (
    <ClipboardIssue
      issue={issue}
      compact={hasData}
      bridge={clipboard()}
      refresh={refresh}
      privacy={() => showPrivacy(true)}
    />
  );
  return (
    <TooltipProvider>
      <ArtworkContext value={artwork}>
        <Commands
          key={presentation}
          value={{ commands, picked: command.picked, setPicked: command.setPicked }}
        >
          <article className="clipboard-window history">
            <header className="topline clipboard-header">
              <SearchBox
                placeholder={t('placeholder')}
                query={query}
                change={(q) => {
                  search(q);
                  choose('');
                }}
              />
              <TypeFilter
                value={filter}
                change={(v) => {
                  filterBy(v);
                  choose('');
                }}
              />
            </header>
            {hasData && feedback && <div className="px-4 pb-2">{feedback}</div>}
            <div className="history-body">
              {!hasData && feedback ? (
                feedback
              ) : item ? (
                <>
                  <HistoryList
                    siteIcons={state?.siteIcons === true}
                    rows={rows}
                    index={index}
                    choose={choose}
                    enter={enter}
                    menu={(clip) => (
                      <CommandMenu context item={clip} start={command.start}>
                        <ItemMenuItem onSelect={() => act(clip, 'attach')}>
                          <Plus />
                          {t('add')}
                        </ItemMenuItem>
                        {options(clip)}
                      </CommandMenu>
                    )}
                  />
                  <div className="details">
                    {answering ? (
                      <Answer state={command} />
                    ) : (
                      <RecordPreview
                        key={`${item.id}:${item.copiedAt}`}
                        item={item}
                        keepSelection={() => select(item.id)}
                      />
                    )}
                  </div>
                </>
              ) : (
                state && (
                  <div className="empty">
                    <ClipboardList />
                    <b>{hasData ? t('noMatches') : state.enabled ? t('empty') : t('off')}</b>
                    {!hasData && !state.enabled && (
                      <p className="max-w-sm text-center text-sm text-muted-foreground">
                        {t('notice')}
                      </p>
                    )}
                    <Button
                      variant="secondary"
                      onClick={() => (hasData ? clear() : showPrivacy(true))}
                    >
                      {hasData ? t('reset') : t('privacy')}
                    </Button>
                  </div>
                )
              )}
            </div>
            {!state || (!hasData && issue) ? null : answering ? (
              <AnswerBar state={command} />
            ) : (
              <ClipDock
                left={
                  <AddToTask
                    disabled={!item}
                    onClick={() => {
                      if (item) act(item, 'attach');
                    }}
                  />
                }
              >
                {item && (
                  <>
                    <CommandButton key={item.id} item={item} start={command.start} />
                    <span className="dock-divider" />
                    <QuickPasteButton item={item} onClick={() => enter(item)} />
                  </>
                )}
                <MoreActions paused={!state?.enabled} privacy={() => showPrivacy(true)}>
                  {item && options(item)}
                </MoreActions>
              </ClipDock>
            )}
          </article>
          {state && privacy && (
            <Privacy
              state={state}
              close={() => showPrivacy(false)}
              refresh={refresh}
              accessibility={!!snapshot?.accessibilityTrusted}
            />
          )}
          <ToastHost top={12} />
        </Commands>
      </ArtworkContext>
    </TooltipProvider>
  );
}
