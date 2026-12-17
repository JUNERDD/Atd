import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
  Captions,
  Mic,
  MicOff,
  Minimize2,
  PhoneOff,
  ScreenShare,
  ScreenShareOff,
  Volume2,
  VolumeX,
  Square,
  ExternalLink,
} from 'lucide-react';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { Button } from '@atd/ui/components/button';
import { IconButton } from '../../components/icon-button';
import { focusPanelInput } from '../agent/use-panel-window';
import { VoiceText } from './voice-text';
import { Elapsed } from './wave';
import { CallLight, type LightPhase } from './call-light';
import type { CallView } from './call-state';
import type { CallSession } from './call-session';
import { CallDetail } from './call-detail';
import './call.css';

function lightPhase({ muted, request, phase }: CallView): LightPhase {
  if (request?.kind === 'confirmation') return 'approval';
  if (phase === 'speaking') return 'answer';
  if (muted || phase === 'paused') return 'hold';
  if (phase === 'waiting' || phase === 'finalizing') return 'thinking';
  if (phase === 'preparing') return 'connecting';
  return 'ready';
}

function Duration({ since }: { since: number }) {
  const elapsed = () => Math.floor((Date.now() - since) / 1000);
  const [seconds, setSeconds] = useState(elapsed);
  useEffect(() => {
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - since) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [since]);
  return <Elapsed seconds={seconds} className="voice-duration" />;
}

function CaptionsBox({
  text,
  resume,
  visible,
}: {
  text: string;
  resume: boolean;
  visible: boolean;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = viewport.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [text]);
  return (
    <ScrollArea
      className="voice-captions"
      viewportRef={viewport}
      scrollShadow={false}
      inert={!visible}
      aria-hidden={!visible}
    >
      <p>
        <VoiceText text={text} resume={resume} />
      </p>
    </ScrollArea>
  );
}

export function FullCall({
  call,
  open,
  stop,
  active,
  isFullCallOpen,
}: {
  call: CallSession;
  open: (runId?: string) => void;
  stop: () => void;
  active: boolean;
  isFullCallOpen: () => boolean;
}) {
  const { t } = useTranslation('voice');
  const view = useSyncExternalStore(call.subscribe, call.snapshot);
  const {
    phase,
    speaker,
    muted,
    results,
    request,
    review,
    attachments,
    page,
    warning,
    manual,
    caption,
    sharing,
    shareArea,
    selecting,
  } = view;
  const [hidden, setHidden] = useState<string | null>(null);
  const { captions } = view;
  const [initialCaption] = useState(view.captionId);
  const result = results[page];
  const details = Boolean(request || review || (result && result.runId !== hidden));
  const approval = request?.kind === 'confirmation';
  const draft = request?.kind === 'input' && request.voiceDraft;
  const pushToTalk = manual && phase === 'paused' && !muted && !approval && !draft;
  const status = approval
    ? 'approval'
    : muted
      ? 'muted'
      : phase === 'ready' && active
        ? 'waiting'
        : phase;
  const hide = useCallback(() => setHidden(result?.runId ?? null), [result]);
  const root = useRef<HTMLElement>(null);
  const fullCallOpenRef = useRef(isFullCallOpen);
  useLayoutEffect(() => {
    fullCallOpenRef.current = isFullCallOpen;
  });
  useLayoutEffect(() => {
    const original = document.activeElement;
    root.current?.focus({ preventScroll: true });
    return () => {
      requestAnimationFrame(() => {
        if (fullCallOpenRef.current() || document.activeElement !== document.body) return;
        if (original instanceof HTMLElement && original.isConnected && original !== document.body)
          original.focus({ preventScroll: true });
        else focusPanelInput();
      });
    };
  }, []);
  // Approvals, page edges and microphone transitions can remove or disable a control.
  // Restore a neutral target without taking focus from an editor or an overlying modal dialog.
  useLayoutEffect(() => {
    const container = root.current;
    const focused = document.activeElement;
    if (
      container &&
      !container.closest('[inert], [aria-hidden="true"]') &&
      (focused === document.body || (container.contains(focused) && focused?.matches(':disabled')))
    )
      container.focus({ preventScroll: true });
  }, [
    request?.id,
    request?.revision,
    review?.turnId,
    result?.runId,
    details,
    phase,
    muted,
    active,
    sharing,
    selecting,
  ]);
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.isComposing || event.defaultPrevented || event.key !== 'Escape') return;
      const container = root.current;
      if (!container || container.closest('[inert], [aria-hidden="true"]')) return;
      const { target } = event;
      if (target !== document.body && !(target instanceof Node && container.contains(target)))
        return;
      event.preventDefault();
      event.stopPropagation();
      if (request || review) return;
      if (details) hide();
      else call.control('collapse');
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [call, details, hide, request, review]);
  return (
    <section
      ref={root}
      className="voice-call dark"
      data-detail={details}
      data-approval={approval}
      aria-label={t('call.live')}
      tabIndex={-1}
    >
      <header className="panel-header">
        <Duration since={call.started} />
        {view.taskId && !details && (
          <IconButton
            variant="glass-ghost"
            className="header-button"
            label={t('call.open')}
            onClick={() => open(result?.runId)}
          >
            <ExternalLink />
          </IconButton>
        )}
        <IconButton
          variant="glass-ghost"
          className="header-button"
          label={
            sharing && shareArea
              ? t('call.stopArea', { area: shareArea })
              : t(sharing ? 'call.stopSharing' : 'call.share')
          }
          aria-pressed={sharing}
          disabled={
            !sharing &&
            (Boolean(request) || (!pushToTalk && !['ready', 'listening'].includes(phase)))
          }
          onClick={() => call.control(sharing ? 'stopSharing' : 'share')}
        >
          {sharing ? <ScreenShareOff /> : <ScreenShare />}
        </IconButton>
        <IconButton
          variant="glass-ghost"
          className="header-button"
          label={t('call.captions')}
          aria-pressed={captions}
          onClick={call.toggleCaptions}
        >
          <Captions />
        </IconButton>
        <IconButton
          variant="glass-ghost"
          className="header-button"
          label={t('call.collapse')}
          onClick={() => call.control('collapse')}
        >
          <Minimize2 />
        </IconButton>
      </header>
      <div className="voice-stage">
        <div className="voice-light">
          <CallLight
            phase={status === 'waiting' ? 'thinking' : lightPhase(view)}
            level={call.getLevel}
          />
        </div>
        {details && (
          <CallDetail
            call={call}
            open={open}
            request={request}
            review={review}
            attachments={attachments}
            page={page}
            results={results}
            hide={hide}
          />
        )}
      </div>
      <div className="voice-copy">
        <div className="flex flex-wrap items-center justify-center gap-2">
          {sharing && shareArea && !warning && !approval && !draft && (
            <span className="inline-flex items-center gap-1 text-xs tabular-nums">
              <ScreenShare className="size-3.5" aria-hidden="true" />
              <span className="sr-only">{t('call.sharedImage')}</span>
              {shareArea}
            </span>
          )}
          <output>
            {draft
              ? t('draft.help')
              : warning ||
                (review && !approval && !selecting
                  ? t('call.reviewBeforeSend')
                  : pushToTalk
                    ? t('call.manual')
                    : t(`phase.${status}`))}
          </output>
          {result && !details && (
            <Button size="sm" variant="glass" onClick={() => setHidden(null)}>
              {t('call.show')}
            </Button>
          )}
          {phase === 'paused' && !muted && !approval && !draft && (
            <Button size="sm" variant="glass" onClick={() => call.control('resume')}>
              {t(pushToTalk ? 'call.begin' : 'settings.resume')}
            </Button>
          )}
          {phase === 'speaking' && (
            <Button size="sm" variant="glass" onClick={() => call.control('interrupt')}>
              {t('call.interrupt')}
            </Button>
          )}
          {phase === 'listening' && manual && (
            <Button size="sm" disabled={muted} onClick={() => call.control('finish')}>
              {t('call.send')}
            </Button>
          )}
          {active && !approval && !draft && (
            <IconButton label={t('call.stop')} onClick={stop}>
              <Square />
            </IconButton>
          )}
        </div>
        {caption ? (
          <CaptionsBox
            key={view.captionId}
            text={caption}
            resume={view.captionId === initialCaption}
            visible={captions && !approval && !draft}
          />
        ) : !view.taskId ? (
          <p className="text-sm">{t('call.privacy')}</p>
        ) : null}
      </div>
      <footer className="voice-call-controls">
        <IconButton
          label={t(muted ? 'call.unmute' : 'call.mute')}
          aria-pressed={muted}
          disabled={Boolean(approval || draft)}
          variant="glass"
          onClick={() => call.control(muted ? 'unmute' : 'mute')}
        >
          {muted ? <MicOff /> : <Mic />}
        </IconButton>
        <IconButton
          label={t('call.end')}
          className="voice-hangup"
          variant="destructive"
          onClick={() => call.end()}
        >
          <PhoneOff />
        </IconButton>
        <IconButton
          label={t(speaker ? 'call.speakerOff' : 'call.speakerOn')}
          aria-pressed={speaker}
          variant="glass"
          onClick={() => call.control(speaker ? 'speakerOff' : 'speakerOn')}
        >
          {speaker ? <Volume2 /> : <VolumeX />}
        </IconButton>
      </footer>
    </section>
  );
}
