import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import type { VoiceBridge, VoicePhase, VoiceStart } from '../../../client/voice-contract';
import { useSettingsSectionExit } from '../../settings/settings-navigation';
import { VoiceChannel } from '../channel';
import { messageOf } from '../../../lib/errors';
import { VoiceMeter, VoiceWave } from '../wave';
import { VoiceText } from '../voice-text';
import { isWindowVisible, onPageVisibilityChange } from '../../../window-state';

type Trial = Extract<VoiceStart, { kind: 'trial' }>;

export function TrialButton({
  bridge,
  request,
  onSettled,
  disabled = false,
}: {
  bridge: VoiceBridge;
  request: Trial;
  onSettled: () => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation('voice');
  const current = useRef<VoiceChannel | null>(null);
  const [phase, setPhase] = useState<VoicePhase | null>(null);
  const [level, setLevel] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const recording = request.direction !== 'output' && phase !== 'speaking';
  const startLabel = {
    input: t('settings.record'),
    output: t('settings.listen'),
    duplex: t('settings.testCall'),
  }[request.direction];
  useSettingsSectionExit(() => {
    setText('');
    setPhase(null);
    setLevel(0);
    setError('');
  });
  // A hidden settings window can keep its active page mounted. The section's
  // Activity also disconnects layout effects when navigating to another page.
  useLayoutEffect(() => {
    function cancel() {
      current.current?.close('cancel');
      current.current = null;
    }
    function hide() {
      if (isWindowVisible()) return;
      cancel();
      setPhase(null);
      setLevel(0);
      setText('');
      setError('');
    }
    const stopListening = onPageVisibilityChange(hide);
    return () => {
      stopListening();
      cancel();
    };
  }, []);
  function settle() {
    current.current = null;
    setPhase(null);
    onSettled();
  }
  function start() {
    if (current.current || !isWindowVisible()) return;
    setText('');
    setError('');
    setLevel(0);
    setSeconds(0);
    setPhase('preparing');
    const channel = new VoiceChannel(
      bridge,
      (event) => {
        switch (event.kind) {
          case 'phase':
            setPhase(event.phase);
            if (event.capturedSeconds !== undefined) setSeconds(event.capturedSeconds);
            return;
          case 'level':
            setLevel(event.level);
            if (event.capturedSeconds !== undefined) setSeconds(event.capturedSeconds);
            return;
          case 'preview':
            setPhase(event.phase);
            if (event.capturedSeconds !== undefined) setSeconds(event.capturedSeconds);
            setText(event.text);
            return;
          case 'final':
            if (event.capturedSeconds !== undefined) setSeconds(event.capturedSeconds);
            setText(event.text);
            channel.close('delivered');
            settle();
            return;
          case 'error':
            setError(event.text || t('failed'));
            channel.close();
            settle();
            return;
          case 'closed':
            channel.close();
            settle();
            return;
          case 'playback':
          case 'action':
          case 'frame':
            return;
        }
      },
      (reason) => {
        setError(messageOf(reason));
        settle();
      },
    );
    current.current = channel;
    void channel.start(request);
  }
  function stop() {
    current.current?.close('cancel');
    setText('');
    settle();
  }
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-2">
      {phase && <output className="text-xs text-muted-foreground">{t(`phase.${phase}`)}</output>}
      {phase && recording && (
        <VoiceWave
          phase={phase}
          level={level}
          seconds={seconds}
          control={(action) => current.current?.control(action)}
        />
      )}
      <Button
        size="sm"
        variant={phase ? 'secondary' : 'outline'}
        disabled={!phase && disabled}
        onClick={phase ? stop : start}
      >
        {phase === 'speaking' && <VoiceMeter phase={phase} level={level} />}
        {phase === 'speaking' ? t('settings.stopSample') : phase ? t('cancel') : startLabel}
      </Button>
      {error && (
        <p role="alert" className="settings-inline-error">
          {error}
        </p>
      )}
      {text && (
        <p
          className="min-w-0 basis-full text-sm wrap-anywhere"
          aria-label={t('settings.testResult')}
        >
          <VoiceText text={text} />
        </p>
      )}
    </div>
  );
}
