import {
  useContext,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import { Kbd, KbdGroup } from '@atd/ui/components/kbd';
import { Tooltip, TooltipContent, TooltipTrigger } from '@atd/ui/components/tooltip';
import type { ForcedAsk } from '@atd/agent-contracts';
import { answerRequest } from '../../../client/agent/bridge-client';
import type { ConfirmationRequest } from '../../../client/agent/permission-schema';
import { agentApi } from '../use-agent';
import { messageOf } from '../../../lib/errors';
import { shortcutKeys } from '../../../lib/shortcuts';
import { isTextEntryFocused } from '../../../lib/text-entry';
import { HitlActions } from '../../../components/hitl-actions';
import { ApprovalInterceptorContext } from './approval-interceptor';
import { ComputerApprovalNote } from './computer-approval-note';
import { DetailBox } from './detail-box';
import { approvalContent } from './spoken-command';
import { scopeKey, scopeValues } from './permission-copy';
import { PluginLink } from './plugin-link';
import { useComputerActTarget } from './use-computer-act-target';

/** Display cap for the approval detail; the full value stays one copy click away. */
const DETAIL_PREVIEW_CHARS = 2000;

/** Keep a key intended for the conversation from deciding a voice request.
 * Assistive devices still have the button's native press action (including detail 0). */
export function VoiceDecisionButton(props: Omit<ComponentProps<typeof Button>, 'onKeyDown'>) {
  return (
    <Button
      {...props}
      type="button"
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ' || event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    />
  );
}

/** Platform shortcut hint in the shared launcher style (symbols on macOS, words elsewhere). */
export function ShortcutHint({ accelerator }: { accelerator: string }) {
  const platform = window.desktop?.platform ?? 'web';
  return (
    <KbdGroup>
      {shortcutKeys(accelerator, platform).map((key) => (
        <Kbd key={key}>{key}</Kbd>
      ))}
    </KbdGroup>
  );
}

/**
 * Which plugin demanded this confirm and why, first in the card: "<Plugin> asks you to confirm:
 * <reason>". The name links to the plugin's page; the reason is the plugin's own text.
 */
function ForcedAskNote({ forcedBy }: { forcedBy: ForcedAsk }) {
  const { t } = useTranslation('tasks');
  const reason = forcedBy.reason?.trim();
  return (
    <p className="text-xs wrap-anywhere text-muted-foreground">
      <PluginLink pluginId={forcedBy.pluginId} name={forcedBy.pluginName} className="align-top" />{' '}
      {reason ? t('permission.forced.reason', { reason }) : t('permission.forced.noReason')}
    </p>
  );
}

function DecisionButton({
  explicit,
  onControlsKeyDown,
  ...props
}: Omit<ComponentProps<typeof Button>, 'type' | 'onKeyDown'> & {
  explicit: boolean;
  onControlsKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
}) {
  return explicit ? (
    <VoiceDecisionButton {...props} />
  ) : (
    <Button {...props} type="button" onKeyDown={onControlsKeyDown} />
  );
}

export function ApprovalControls({
  request,
  focusOnMount = true,
  hideTitle = false,
  inCall = false,
}: {
  request: ConfirmationRequest;
  /** Focus the allow-once action on mount; the popover's pager turns it off after paging. */
  focusOnMount?: boolean;
  /** Hide the scope title when the popover header already merges it (single approval). */
  hideTitle?: boolean;
  /** A call accepts an explicit press on one of two decisions for this request only. */
  inCall?: boolean;
}) {
  const { t } = useTranslation('tasks');
  const onceRef = useRef<HTMLButtonElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const interceptor = useContext(ApprovalInterceptorContext);
  const navigation = !inCall && interceptor?.matches(request) ? interceptor : null;
  const explicit = inCall || Boolean(request.voiceApproval || navigation);
  const { detail, note } = approvalContent(request);
  const title = scopeKey(request);
  const preview =
    !explicit && detail.length > DETAIL_PREVIEW_CHARS
      ? `${detail.slice(0, DETAIL_PREVIEW_CHARS)}…`
      : detail;

  useEffect(() => {
    // A HITL arrival autofocuses only when the user is not typing: Enter meant for the draft
    // must never approve.
    if (explicit || !focusOnMount || isTextEntryFocused()) return;
    onceRef.current?.focus();
  }, [request.id, focusOnMount, explicit]);

  // Shell commands off the allowlist get allow once / add to allowlist / deny. A session grant
  // (the same tool, allowed for the rest of the task) is offered only where the service caches
  // one: never for bash or MCP, which it would downgrade to once. A call that asks every time
  // (`askAlways`, such as a submit in the person's own Chrome) and a plugin's forced ask count once
  // whatever the tool (the command may even be on the allowlist), so they offer neither.
  const forced = request.forcedBy;
  const onceOnly = explicit || forced !== undefined || request.askAlways === true;
  const bash = request.scope.tool === 'bash';
  const allowlistEntry = bash && !onceOnly ? request.allowlistEntry : undefined;
  const access = request.scope.tool === 'computerAccess' ? request.scope : null;
  const act = useComputerActTarget(request.scope);
  const sessionGrant = !onceOnly && !bash && request.scope.tool !== 'mcp' && !access;
  // Why the auto tier's review handed this call to the user. The reason is model-written runtime
  // text in the user's language, so it is shown as-is and wraps inside the card.
  const review = request.review;
  const reviewReason = review?.outcome === 'flagged' ? review.reason.trim() : '';
  const reviewNote = !review
    ? ''
    : review.outcome === 'unavailable'
      ? t('permission.review.unavailable')
      : reviewReason
        ? t('permission.review.flagged', { reason: reviewReason })
        : t('permission.review.flaggedNoReason');

  async function settle(action: () => Promise<void>) {
    if (pending) return;
    setPending(true);
    setError('');
    try {
      await action();
      // The call may still be showing this revision until the resolution arrives.
      if (explicit) return;
    } catch (cause) {
      setError(messageOf(cause));
    }
    setPending(false);
  }
  const answer = (decision: 'once' | 'session' | 'declined') =>
    answerRequest(agentApi(), request, { decision });
  const respond = (decision: 'once' | 'session' | 'declined') =>
    settle(() =>
      navigation && decision === 'once'
        ? navigation.approve(() => answer(decision))
        : answer(decision),
    );

  /**
   * Persists the suggested entry first (main saves it and pushes it to the service), then allows
   * this call. A failed save leaves the confirm pending so the user can still decide.
   */
  function addToAllowlist(entry: string) {
    return settle(async () => {
      const added = await window.desktop?.settings.addShellAllowlistEntry(entry).then(
        () => true,
        () => false,
      );
      if (!added) throw new Error(t('permission.bash.addFailed'));
      await answer('once');
    });
  }

  function onControlsKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (pending) return;
    if (event.key === 'Enter' && event.shiftKey) {
      // The second decision (session grant, or add to allowlist for bash) from any focused
      // decision: preventing default stops the focused button's own Enter activation.
      if (!sessionGrant && !allowlistEntry) return;
      event.preventDefault();
      event.stopPropagation();
      void (allowlistEntry ? addToAllowlist(allowlistEntry) : respond('session'));
      return;
    }
    if (event.key === 'Escape') {
      // Decline, not dismiss: stopping propagation keeps the popover-level Esc handler (and the
      // panel-global one) from firing, so the queue region survives a button-focused decline.
      event.preventDefault();
      event.stopPropagation();
      void respond('declined');
    }
  }

  const fullWidth = inCall ? 'h-auto min-h-8 w-full py-1.5 whitespace-normal' : undefined;
  const decline = (
    <DecisionButton
      explicit={explicit}
      variant={inCall ? 'secondary' : 'outline'}
      className={fullWidth}
      disabled={pending}
      onClick={() => void respond('declined')}
      onControlsKeyDown={onControlsKeyDown}
    >
      {bash ? t('permission.bash.deny') : t('permission.decline')}
      {!explicit && <ShortcutHint accelerator="Escape" />}
    </DecisionButton>
  );
  return (
    <div className="approval-controls">
      {hideTitle ? null : (
        <p className="text-sm font-medium">{t(title, scopeValues(request.scope))}</p>
      )}
      {note && <p className="text-xs wrap-anywhere text-muted-foreground">{note}</p>}
      {forced && <ForcedAskNote forcedBy={forced} />}
      {bash && !forced && (
        <p className="text-xs text-muted-foreground">{t('permission.bash.notAllowlisted')}</p>
      )}
      <ComputerApprovalNote scope={request.scope} act={act} />
      {review && <p className="text-xs text-muted-foreground">{reviewNote}</p>}
      {detail ? (
        <DetailBox variant="output" size="sm" copyText={detail} className="approval-detail">
          <pre className="m-0 wrap-anywhere whitespace-pre-wrap">{preview}</pre>
        </DetailBox>
      ) : null}
      <HitlActions error={error}>
        {inCall && decline}
        <DecisionButton
          ref={onceRef}
          explicit={explicit}
          variant={inCall ? 'default' : 'outline'}
          className={fullWidth}
          disabled={pending}
          onClick={() => void respond('once')}
          onControlsKeyDown={onControlsKeyDown}
        >
          {access
            ? t('permission.allowAccess')
            : bash
              ? t('permission.bash.allowOnce')
              : t('permission.allowOnce')}
          {!explicit && <ShortcutHint accelerator="Enter" />}
        </DecisionButton>
        {allowlistEntry ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="outline"
                className="max-w-full"
                disabled={pending}
                onClick={() => void addToAllowlist(allowlistEntry)}
                onKeyDown={onControlsKeyDown}
              >
                <span className="min-w-0 truncate">
                  {t('permission.bash.addToAllowlistEntry', { entry: allowlistEntry })}
                </span>
                <ShortcutHint accelerator="Shift+Enter" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top">
              {t('permission.bash.allowlistHint', { entry: allowlistEntry })}
            </TooltipContent>
          </Tooltip>
        ) : sessionGrant ? (
          // The label stays short beside "Allow once"; the tooltip says how long the grant lasts.
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="outline"
                disabled={pending}
                onClick={() => void respond('session')}
                onKeyDown={onControlsKeyDown}
              >
                {t('permission.allowSession')}
                <ShortcutHint accelerator="Shift+Enter" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top">{t('permission.allowSessionHint')}</TooltipContent>
          </Tooltip>
        ) : null}
        {!inCall && decline}
      </HitlActions>
    </div>
  );
}
