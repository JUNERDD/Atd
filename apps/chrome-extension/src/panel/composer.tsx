import type { TFunction } from 'i18next';
import { ArrowUp, CircleAlert, Globe, Plus, Reply, X } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { OwnInput } from '../channel/payloads.ts';
import type { PageSelection } from '../messages/page-selection.ts';
import { MAX_REQUEST_TEXT } from '../messages/request-limit.ts';
import { extensionPlatform } from '../platform.ts';
import type { AskFailure } from '../messages/views.ts';
import { BLOCK_KEYS } from './block-copy.ts';
import type { ActivePage, ComposeBlock } from './model.ts';
import { useComposer } from './use-composer.ts';
import type { AttachmentNotice } from './use-page-attachment.ts';
import type { PanelChannel } from './use-panel-channel.ts';

/**
 * The longest request the field takes, as the in-page ask's: below the 100 000 characters Atd
 * accepts, so the page's URL and title still fit beside it.
 */
const MAX_TEXT = extensionPlatform.os === 'windows' ? MAX_REQUEST_TEXT : 90_000;

const FAILURE_KEYS = {
  notConnected: 'compose.failure.notConnected',
  notPaired: 'compose.failure.notPaired',
  tooLong: 'compose.failure.tooLong',
  otherHost: 'compose.failure.otherHost',
  serviceUnavailable: 'compose.failure.serviceUnavailable',
  pageChanged: 'compose.failure.pageChanged',
  failed: 'compose.failure.failed',
} as const satisfies Record<AskFailure, string>;

interface Note {
  text: string;
  error: boolean;
}

/**
 * The line under the field, shown only while there is something to know: why the request failed,
 * else why it cannot be sent now, else that this tab's page cannot go along.
 */
function noteOf(
  t: TFunction<'panel'>,
  failure: AskFailure | null,
  block: ComposeBlock | null,
  page: ActivePage,
  attachment: AttachmentNotice | undefined,
): Note | null {
  if (failure) return { text: t(FAILURE_KEYS[failure]), error: true };
  if (block) return { text: t(BLOCK_KEYS[block]), error: false };
  if (attachment === 'confirm' && page.kind === 'web')
    return { text: t('compose.pageConfirm', { site: page.host }), error: false };
  if (attachment === 'unavailable') return { text: t('compose.pageUnavailable'), error: true };
  if (attachment === 'changed') return { text: t('compose.failure.pageChanged'), error: true };
  if (page.kind === 'other')
    return {
      text: t(
        extensionPlatform.os === 'windows' ? 'compose.otherPageWindows' : 'compose.otherPage',
      ),
      error: false,
    };
  return null;
}

/**
 * The page a request takes along: a website's host, removable (the request then goes without the
 * page's URL and title), or the choice to include it again. Other tabs offer no page.
 */
function PageChip({
  page,
  included,
  confirming,
  preparing,
  onChange,
}: {
  page: ActivePage;
  included: boolean;
  confirming: boolean;
  preparing: boolean;
  onChange: (include: boolean) => void;
}) {
  const { t } = useTranslation('panel');
  if (page.kind !== 'web') return null;
  if (!included) {
    return (
      <button
        type="button"
        className="pp-chip pp-chip-add"
        aria-busy={preparing}
        disabled={preparing && extensionPlatform.os !== 'windows'}
        aria-disabled={preparing}
        onClick={() => {
          if (!preparing) onChange(true);
        }}
      >
        <Plus aria-hidden="true" />
        {confirming ? t('compose.confirmPage', { site: page.host }) : t('compose.addPage')}
      </button>
    );
  }
  return (
    <span className="pp-chip" title={page.host}>
      <Globe aria-hidden="true" />
      <span className="pp-chip-name">{page.host}</span>
      <button
        type="button"
        className="pp-chip-x"
        aria-label={t('compose.removePage')}
        title={t('compose.removePage')}
        onClick={() => onChange(false)}
      >
        <X aria-hidden="true" />
      </button>
    </span>
  );
}

/** The conversation a request replies to, by its title; removing it sends a new task instead. */
function ReplyChip({ title, onRemove }: { title: string; onRemove: () => void }) {
  const { t } = useTranslation('panel');
  return (
    <span className="pp-chip pp-chip-reply" title={t('compose.replyingTo', { title })}>
      <Reply aria-hidden="true" />
      <span className="pp-chip-name">{title}</span>
      <button
        type="button"
        className="pp-chip-x"
        aria-label={t('compose.removeReply')}
        title={t('compose.removeReply')}
        onClick={onRemove}
      >
        <X aria-hidden="true" />
      </button>
    </span>
  );
}

/**
 * The conversation the composer replies to: its task and title. `at` changes on every Reply
 * pressed, and each time the field takes focus.
 */
export interface ComposerReply {
  taskId: string;
  title: string;
  at: number;
}

/**
 * The panel's composer (D10, replacing the hand-off to the in-page ask): the request, the
 * conversation it replies to and the page it takes along, and Send. Return sends and Shift-Return
 * starts a new line; an IME composition keeps its Return. While the request cannot go, the draft
 * stays editable and the line under it says why.
 */
export function Composer({
  page,
  rememberPage,
  block,
  reply,
  onRemoveReply,
  channel,
  takeOwnInput,
}: {
  page: ActivePage;
  block: ComposeBlock | null;
  reply: ComposerReply | null;
  onRemoveReply: () => void;
  channel: Pick<PanelChannel, 'send' | 'onAskStatus' | 'preparePage' | 'view'>;
  rememberPage: (tabId: number, selection: PageSelection) => void;
  takeOwnInput: () => OwnInput | undefined;
}) {
  const { t } = useTranslation('panel');
  const noteId = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const focusField = useCallback(() => field.current?.focus(), []);
  const composer = useComposer({
    page,
    block,
    replyTo: reply?.taskId ?? null,
    send: channel.send,
    onAskStatus: channel.onAskStatus,
    preparePage: channel.preparePage,
    pageAuthorization: channel.view?.pageAuthorization,
    rememberPage,
    takeOwnInput,
    failed: focusField,
  });
  // The panel opens to write a request, so the field takes focus as it appears, as the in-page
  // ask's does when it opens.
  useEffect(() => field.current?.focus({ preventScroll: true }), []);
  // Reply on a conversation: the person writes the reply next.
  const replyAt = reply?.at;
  useEffect(() => {
    if (replyAt !== undefined) field.current?.focus({ preventScroll: true });
  }, [replyAt]);
  const note = noteOf(t, composer.failure, block, page, composer.attachmentNotice);
  const withPage = page.kind === 'web' && composer.includePage;
  const placeholder = reply
    ? t('compose.placeholderReply')
    : withPage
      ? t('compose.placeholder')
      : t(
          extensionPlatform.os === 'windows'
            ? 'compose.placeholderNoPageWindows'
            : 'compose.placeholderNoPage',
        );
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    composer.submit();
  };
  return (
    <form
      className="pp-compose"
      onSubmit={(event) => {
        event.preventDefault();
        composer.submit();
      }}
    >
      <div className="pp-compose-box">
        <textarea
          ref={field}
          className="pp-compose-field"
          rows={2}
          maxLength={MAX_TEXT}
          enterKeyHint="send"
          value={composer.text}
          readOnly={composer.sending}
          placeholder={placeholder}
          aria-label={t('compose.label')}
          aria-describedby={note ? noteId : undefined}
          aria-invalid={composer.failure !== null}
          onChange={(event) => composer.setText(event.currentTarget.value)}
          onKeyDown={onKeyDown}
        />
        <div className="pp-compose-bar">
          {reply ? (
            <ReplyChip
              title={reply.title}
              onRemove={() => {
                onRemoveReply();
                focusField();
              }}
            />
          ) : null}
          <PageChip
            page={page}
            included={composer.includePage}
            confirming={composer.confirmPage}
            preparing={composer.preparingPage}
            onChange={(include) => {
              composer.setIncludePage(include);
              if (
                extensionPlatform.os !== 'windows' ||
                !include ||
                composer.confirmPage ||
                (page.kind === 'web' && page.selection !== undefined)
              )
                focusField();
            }}
          />
          <button
            type="submit"
            className="btn-filled btn-icon pp-send"
            disabled={!composer.canSend && !composer.sending}
            aria-disabled={composer.sending}
            aria-busy={composer.sending}
            aria-label={t('compose.send')}
            title={t('compose.send')}
          >
            {composer.sending ? (
              <span className="activity-indicator" aria-hidden="true" />
            ) : (
              <ArrowUp aria-hidden="true" />
            )}
          </button>
        </div>
      </div>
      {extensionPlatform.os === 'windows' ? (
        <output className="sr-only">
          {composer.attachmentNotice === 'confirm' ? note?.text : ''}
        </output>
      ) : null}
      {note ? (
        <p
          id={noteId}
          className="field-message pp-compose-note"
          data-tone={note.error ? 'error' : undefined}
          role={note.error ? 'alert' : undefined}
        >
          {note.error ? <CircleAlert aria-hidden="true" /> : null}
          {note.text}
        </p>
      ) : null}
    </form>
  );
}
