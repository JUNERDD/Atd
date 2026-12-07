import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { OwnInput } from '../channel/payloads.ts';
import { buildDiagEvent, summarizeError } from '../diagnostics/sanitize.ts';
import type { PageSelection } from '../messages/page-selection.ts';
import type { PanelMessage } from '../messages/panel.ts';
import type { PanelView } from '../messages/views.ts';
import { PageErrorBoundary } from '../pages/error-boundary.tsx';
import { linkStatus, shellAnswers } from '../pages/link.ts';
import { usePlatformPolicy } from '../pages/use-platform-policy.ts';
import { useAtdLanguage } from '../pages/use-atd-language.ts';
import { Composer, type ComposerReply } from './composer.tsx';
import { ConnectView } from './connect-view.tsx';
import { EmptyState } from './empty-state.tsx';
import {
  composeBlock,
  conversationsOf,
  reachOf,
  replyingTo,
  screenFor,
  siteOf,
  type ActivePage,
} from './model.ts';
import { NoticeView } from './notice-view.tsx';
import { RunsGroup } from './runs-group.tsx';
import { SURFACE } from './surface.ts';
import { PanelToolbar } from './toolbar.tsx';
import { useActivePage } from './use-active-page.ts';
import { useOwnInput } from './use-own-input.ts';
import { usePanelChannel, type PanelChannel } from './use-panel-channel.ts';

type Act = (message: PanelMessage, options?: { close: boolean }) => void;

/**
 * Esc dismisses the popup, as it does a Mac popover, unless it closes the open menu first; the
 * side panel stays until it is closed.
 */
function useCloseOnEscape() {
  useEffect(() => {
    if (SURFACE !== 'popup') return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector(':popover-open')) window.close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
}

/**
 * True from the first frame after a view was shown: runs that arrive later (the request just
 * sent) settle in, while the ones the panel opened with are simply there.
 */
function useSettled(loaded: boolean): boolean {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!loaded || settled) return;
    const frame = requestAnimationFrame(() => setSettled(true));
    return () => cancelAnimationFrame(frame);
  }, [loaded, settled]);
  return settled;
}

/**
 * The panel's content between its toolbar and its composer: it scrolls, with the kit's scroll
 * edge where content continues under either (no dividers), and centers an empty state in its
 * free space.
 */
function Body({ settled = false, children }: { settled?: boolean; children: ReactNode }) {
  return (
    <main className="pp-body" data-settled={settled || undefined}>
      <div className="scroll-edge-top" aria-hidden="true" />
      <div className="pp-content">{children}</div>
      <div className="scroll-edge-bottom" aria-hidden="true" />
    </main>
  );
}

/** Until the first state arrives: a spinner that appears only if it takes a while. */
function Loading() {
  const { t } = useTranslation('panel');
  return (
    <output className="pp-loading">
      <span className="activity-indicator" aria-hidden="true" />
      <span className="sr-only">{t('loading')}</span>
    </output>
  );
}

interface MainProps {
  view: PanelView;
  settled: boolean;
  page: ActivePage;
  rememberPage: (tabId: number, selection: PageSelection) => void;
  act: Act;
  channel: PanelChannel;
  takeOwnInput: () => OwnInput | undefined;
}

/**
 * Paired: the conversations in this browser (or, before anything has, what the panel is for and
 * where the in-page ask is), then the composer, kept in view at the bottom. Reply on a
 * conversation makes the composer reply to it until the person removes its chip or the panel no
 * longer lists it.
 */
function MainView({ view, settled, page, rememberPage, act, channel, takeOwnInput }: MainProps) {
  const { t } = useTranslation('panel');
  const conversations = useMemo(() => conversationsOf(view.runs), [view.runs]);
  const [replyTo, setReplyTo] = useState<{ taskId: string; at: number } | null>(null);
  const replying = replyingTo(conversations, replyTo?.taskId ?? null);
  const reply: ComposerReply | null =
    replying && replyTo
      ? {
          taskId: replying.taskId,
          title: replying.latest.title.trim() || t('runs.untitled'),
          at: replyTo.at,
        }
      : null;
  return (
    <>
      <Body settled={settled}>
        {conversations.length > 0 ? (
          <RunsGroup
            conversations={conversations}
            reach={reachOf(view)}
            send={act}
            onReply={(taskId) => setReplyTo({ taskId, at: performance.now() })}
          />
        ) : (
          <EmptyState title={t('empty.title')} body={t('empty.body')}>
            {view.askShortcut ? (
              <p className="pp-tip">{t('empty.shortcut', { shortcut: view.askShortcut })}</p>
            ) : null}
          </EmptyState>
        )}
      </Body>
      <Composer
        page={page}
        rememberPage={rememberPage}
        block={composeBlock(view, page)}
        reply={reply}
        onRemoveReply={() => setReplyTo(null)}
        channel={channel}
        takeOwnInput={takeOwnInput}
      />
    </>
  );
}

/**
 * The extension's panel (decision 10), laid out as a Mac sidebar: a toolbar with the connection
 * and the More menu, the runs in this browser, and the composer that sends a request to Atd from
 * the tab the window shows. Before pairing, or while Atd cannot be reached, the content is one
 * explanation and the step that may help. Loaded from another folder than Atd's, the toolbar adds
 * Update, as Atd's own panel header does. The background owns every state and side effect; the
 * panel renders its latest view, follows the active tab itself, and sends intents. As the toolbar
 * popup, choices that move the person elsewhere (a tab, Atd) close it; the side panel stays beside
 * the tabs.
 */
export function Panel() {
  const { t } = useTranslation('panel');
  const policy = usePlatformPolicy();
  const channel = usePanelChannel();
  const { view, send } = channel;
  const { page, remember } = useActivePage();
  const takeOwnInput = useOwnInput();
  useAtdLanguage(view?.prefs.language ?? null);
  useCloseOnEscape();
  const act = useCallback<Act>(
    (message, options) => {
      send(message);
      if (options?.close && SURFACE === 'popup') window.close();
    },
    [send],
  );
  const loaded = view !== null && page.kind !== 'loading' ? view : null;
  const screen = loaded ? screenFor(loaded) : null;
  const settled = useSettled(loaded !== null);
  const onRenderError = useCallback(
    (error: Error) =>
      send(
        buildDiagEvent(
          'error',
          'react',
          summarizeError(error, 'Panel render error'),
          'render_error',
        ),
      ),
    [send],
  );
  return (
    <PageErrorBoundary
      className="pp-body"
      fallbackMessage={t('errorFallback')}
      onError={onRenderError}
    >
      <PanelToolbar
        status={loaded ? linkStatus(loaded, reachOf(loaded)) : null}
        site={loaded ? siteOf(loaded, page, policy) : null}
        outdated={loaded?.outdated ?? false}
        shellEnabled={loaded ? shellAnswers(loaded) : false}
        onChoose={act}
      />
      {!loaded || !screen ? (
        <Body>
          <Loading />
        </Body>
      ) : screen.kind === 'main' ? (
        <MainView
          view={loaded}
          settled={settled}
          page={page}
          rememberPage={remember}
          act={act}
          channel={channel}
          takeOwnInput={takeOwnInput}
        />
      ) : (
        <Body>
          {screen.kind === 'notice' ? (
            <NoticeView notice={screen.notice} send={act} />
          ) : (
            <ConnectView pairing={loaded.pairing} profileLabel={loaded.profileLabel} send={act} />
          )}
        </Body>
      )}
    </PageErrorBoundary>
  );
}
