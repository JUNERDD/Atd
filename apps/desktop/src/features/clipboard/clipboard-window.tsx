import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useClipboardKeys } from './use-clipboard-keys';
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
import { clipboard, type Clip } from './records';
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
import { Commands, useCommand, type Request } from './use-command';
import { Answer, AnswerBar } from './answer';
import { useHistoryPages } from './use-history-pages';
import { Privacy } from './privacy';
import '../providers/providers.css';
import './clipboard.css';

function startOfToday() {
  return new Date().setHours(0, 0, 0, 0);
}

export function ClipboardWindow() {
  const { t } = useTranslation('clipboard');
  const { snapshot } = useSettingsSnapshot();
  useAppLanguage(snapshot?.language);
  useAppTheme(snapshot);
  const commands = useAgentCommands();
  const [presentation, setPresentation] = useState(0);
  const [privacy, showPrivacy] = useState(false);
  const [today, setToday] = useState(startOfToday);
  const history = useHistoryPages(today);
  const {
    query,
    filter,
    item,
    interactive,
    pending,
    state,
    visible,
    loading,
    failed,
    refresh,
    rows,
    records,
    index,
    count,
    select,
    setViewport,
  } = history;
  const artwork = useClipboardArtwork(records, state?.siteIcons === true);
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
  function run(request: Request) {
    // A context menu may belong to a different page than the keyboard selection.
    if (!history.canAct(request.item)) return;
    select(request.item.id);
    command.start(request);
  }
  function act(clip: Clip, action: CallParams<'clips.action'>['action']) {
    if (!history.canAct(clip)) return;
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
    command.clear();
    history.change({ query: '', filter: 'all' });
  }
  // A new invocation must not inherit a command, filter or open menu.
  const visibilityChanged = useEffectEvent(() => {
    if (document.documentElement.dataset.windowVisible === 'false') {
      command.clear();
      history.reset();
      showPrivacy(false);
      setPresentation((id) => id + 1);
    } else {
      setToday(startOfToday());
      document.querySelector<HTMLInputElement>('[data-search]')?.focus();
    }
  });
  useEffect(() => onWindowVisible(() => visibilityChanged()), []);
  useClipboardKeys(history, command, privacy, clear, act);

  const source = command.request?.item;
  const missing = source && !records.some((row) => row.id === source.id);
  const stopCommand = useEffectEvent((target: Clip) => {
    if (command.request?.item === target) command.clear();
  });
  useEffect(() => {
    if (!source || !missing || !state || failed || state.storageError || loading) return;
    if (records.length === state.itemCount) {
      stopCommand(source);
      return;
    }
    // Reordering can move a live source outside every resident page. Resolve
    // its exact generation against the archive before discarding the answer.
    let current = true;
    const { id, copiedAt } = source;
    void clipboard()
      .content({ id, copiedAt })
      .catch(() => {
        if (current) stopCommand(source);
      });
    return () => {
      current = false;
    };
  }, [source, missing, state, failed, loading, records.length]);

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
  const hasData = !!state?.itemCount;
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
    <TooltipProvider skipDelayDuration={0}>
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
                pending={pending}
                change={(query) => {
                  command.clear();
                  history.change({ query, filter });
                }}
              />
              <TypeFilter
                value={filter}
                change={(filter) => {
                  command.clear();
                  history.change({ query, filter });
                }}
              />
            </header>
            {hasData && feedback && <div className="px-4 pb-2">{feedback}</div>}
            <div className="history-body" aria-busy={pending}>
              {!hasData && feedback ? (
                feedback
              ) : count > 0 || answering ? (
                <>
                  <HistoryList
                    siteIcons={state?.siteIcons === true}
                    visible={visible}
                    interactive={interactive}
                    scope={history.scope}
                    rows={rows}
                    count={count}
                    setViewport={setViewport}
                    index={index}
                    choose={choose}
                    enter={enter}
                    menu={(clip) => (
                      <CommandMenu context item={clip} start={run}>
                        <ItemMenuItem onSelect={() => act(clip, 'attach')}>
                          <Plus />
                          {t('add')}
                        </ItemMenuItem>
                        {options(clip)}
                      </CommandMenu>
                    )}
                  />
                  <div className="details" inert={!interactive && !answering}>
                    {answering ? (
                      <Answer state={command} />
                    ) : item ? (
                      <RecordPreview
                        item={item}
                        canAct={history.canAct}
                        keepSelection={() => select(item.id)}
                      />
                    ) : null}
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
                inert={!interactive}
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
                    <CommandButton key={item.id} item={item} start={run} />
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
