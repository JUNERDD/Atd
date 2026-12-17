import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Mic } from 'lucide-react';
import { MAX_ATTACHMENTS, type VoiceSettings } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@atd/ui/components/dialog';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { Textarea } from '@atd/ui/components/textarea';
import { VoiceAttachments } from './voice-attachments';
import type { FileRef } from '../../client/agent/task-schema';
import type { VoiceBridge } from '../../client/voice-contract';
import { messageOf } from '../../lib/errors';
import { agentApi } from '../agent/use-agent';
import { QueueOptions } from './queue-options';
import {
  submitTurn,
  type Destination,
  type HeldSubmitAgent,
  type QueueMode,
  type Turn,
} from './spoken-turn';
import { useAskRecorder, type AskRecorder } from './use-ask-recorder';
import { VoiceWave } from './wave';
import { VoiceText } from './voice-text';

type Props = {
  bridge: VoiceBridge;
  agent: HeldSubmitAgent;
  recorder: AskRecorder;
  target: Destination;
  current: Destination;
  settings: VoiceSettings;
  onClose: () => void;
  show: (id: string, runId?: string) => void;
};

export function PanelAsk({
  bridge,
  agent,
  recorder,
  target,
  current,
  settings,
  onClose,
  show,
}: Props) {
  const { t, i18n } = useTranslation('voice');
  const [to, setTo] = useState(target);
  const changed = current.taskId !== to.taskId || current.expectedRunId !== to.expectedRunId;
  const [turn, setTurn] = useState<Turn | null>(null);
  const [original, setOriginal] = useState('');
  const [text, setText] = useState('');
  const [selection, setSelection] = useState('');
  const [context, setContext] = useState('');
  const [files, setFiles] = useState<FileRef[]>([]);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState('');
  const auto = settings.askSend === 'onRelease';
  const attached = files.length > 0 || Boolean(context);
  const sending = useRef(false);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  async function send(source: Turn, value: string, mode?: QueueMode) {
    if (
      sending.current ||
      changed ||
      !value.trim() ||
      uncertain ||
      (mode ? current.queue !== 'busy' : current.queue !== 'idle')
    )
      return;
    sending.current = true;
    setBusy(true);
    setError('');
    const key = crypto.randomUUID();
    try {
      const detail = await submitTurn(
        agent,
        key,
        'panelAsk',
        to,
        { ...source, text: value.trim() },
        { files, context },
        mode,
      );
      if (active.current) {
        onClose();
        show(detail.task.id, detail.task.runs.at(-1)?.id);
      }
    } catch (cause) {
      if (active.current) {
        if (mode) setUncertain(true);
        setError(mode ? t('call.check') : messageOf(cause));
      }
    } finally {
      agent.releaseTaskHold(key);
      sending.current = false;
      if (active.current) setBusy(false);
    }
  }
  const finish = (source: Turn, raw: string, review: boolean) => {
    setTurn(source);
    setText(source.text);
    setOriginal(raw);
    if (
      !review &&
      auto &&
      to.queue === 'idle' &&
      current.queue === 'idle' &&
      !changed &&
      !attached &&
      !selection
    )
      void send(source, source.text);
  };
  const { phase, level, seconds } = useAskRecorder(recorder, setText, setError, finish);
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  }
  function attach(added: FileRef[]) {
    if (added.length + files.length > MAX_ATTACHMENTS) return setError(t('ask.limit'));
    setFiles([...files, ...added]);
  }
  function transform(style: 'translate' | 'clean') {
    void run(async () => {
      const result = await bridge.transform({
        text,
        style,
        language: i18n.resolvedLanguage ?? 'en',
      });
      setText(result.text);
    });
  }
  const addSelection = () =>
    void run(async () => {
      const { text } = await agentApi().capture('selection');
      if (!text.trim()) return setError(t('ask.empty'));
      setSelection(text);
    });
  const choose = () =>
    void run(async () => {
      const { resources, failures } = await agentApi().chooseFiles();
      if (failures.length) setError(t('ask.failure'));
      attach(resources);
    });
  const shot = () =>
    void run(async () => {
      const screenshot = await window.desktop?.captureScreenshotInput();
      if (screenshot) attach([screenshot.file]);
    });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !sending.current) onClose();
      }}
    >
      <DialogContent className="panel-dialog">
        <DialogHeader>
          <DialogTitle>{t('ask.title')}</DialogTitle>
          <DialogDescription>
            {to.taskId ? t('ask.here', { title: to.title }) : t('ask.new')}{' '}
            {phase && auto ? t('ask.auto') : t('ask.review')}
          </DialogDescription>
        </DialogHeader>
        <ScrollArea className="panel-dialog-scroll" gutter="stable" scrollShadow>
          <div className="panel-dialog-body">
            {phase ? (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <Mic className="size-4" />
                  <VoiceWave
                    phase={phase}
                    level={level}
                    seconds={seconds}
                    control={(action) => recorder.control(action)}
                  />
                  <output>{t(`phase.${phase}`)}</output>
                </div>
                <VoiceText text={text} />
              </>
            ) : (
              <>
                <Textarea
                  aria-label={t('call.review')}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  disabled={busy}
                />
                {turn && (
                  <div className="flex flex-wrap gap-1">
                    {settings.rewriteEnabled && settings.rewrite && text.trim() && (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={() => transform('clean')}
                        >
                          {t('ask.cleanup')}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={() => transform('translate')}
                        >
                          {t('ask.translate')}
                        </Button>
                      </>
                    )}
                    {original && original !== text && (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => setText(original)}
                      >
                        {t('ask.original')}
                      </Button>
                    )}
                    <Button size="sm" variant="outline" disabled={busy} onClick={choose}>
                      {t('ask.attach')}
                    </Button>
                    <Button size="sm" variant="outline" disabled={busy} onClick={shot}>
                      {t('ask.shot')}
                    </Button>
                    {settings.selection === 'preview' && !selection && !context && (
                      <Button size="sm" variant="outline" disabled={busy} onClick={addSelection}>
                        {t('ask.selection')}
                      </Button>
                    )}
                  </div>
                )}
              </>
            )}
            <VoiceAttachments
              context={selection || context}
              files={files}
              disabled={busy}
              accept={
                selection
                  ? () => {
                      setContext(selection);
                      setSelection('');
                    }
                  : null
              }
              remove={(id) => {
                if (id) setFiles(files.filter((file) => file.id !== id));
                else {
                  setSelection('');
                  setContext('');
                }
              }}
            />
            {changed && (
              <>
                <p role="alert">{t('ask.changed')}</p>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || Boolean(phase)}
                  onClick={() => setTo(current)}
                >
                  {t('ask.switch')}
                </Button>
              </>
            )}
            {error && (
              <p className="text-sm text-destructive" role="alert">
                {error}
              </p>
            )}
          </div>
        </ScrollArea>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            {t('cancel')}
          </Button>
          {phase ? (
            <Button
              disabled={phase === 'preparing' || phase === 'finalizing'}
              onClick={() => recorder.finish()}
            >
              {t('finish')}
            </Button>
          ) : uncertain && to.taskId ? (
            <Button
              variant="outline"
              onClick={() => {
                if (to.taskId) show(to.taskId, to.expectedRunId ?? undefined);
                onClose();
              }}
            >
              {t('call.open')}
            </Button>
          ) : current.queue !== 'idle' && !changed ? (
            <QueueOptions
              queue={current.queue}
              attached={attached}
              disabled={busy || !turn || !text.trim() || Boolean(selection)}
              send={(mode) => {
                if (turn) void send(turn, text, mode);
              }}
            />
          ) : (
            <Button
              disabled={!turn || !text.trim() || busy || changed || Boolean(selection)}
              onClick={() => {
                if (turn) void send(turn, text);
              }}
            >
              {t('call.send')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
