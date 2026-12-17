import { useContext, useState } from 'react';
import { Mic } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { VoicePhase } from '../client/voice-contract';
import { CallLight, type LightPhase } from '../features/voice/call-light';
import { DICTATION_ACCELERATOR } from '../features/voice/use-dictation';
import { VoiceEntry } from '../features/voice/voice-context';
import { IconButton } from './icon-button';
import { ItemContextMenu, ItemMenuItem } from './item-menu';

export function VoiceInputButton({
  phase,
  level,
  pause,
  cancel,
  toggle,
  disabled,
}: {
  phase: VoicePhase | null;
  level: number | (() => number);
  toggle: () => void;
  pause: () => void;
  cancel: () => void;
  disabled: boolean;
}) {
  const { t } = useTranslation('voice');
  const entry = useContext(VoiceEntry);
  const ask = entry && !entry.active && !phase && !disabled ? entry.ask : null;
  const pending = phase === 'preparing' || phase === 'finalizing';
  // Pre-warm the compact WebGL orb on first hover/focus or activation and keep it mounted across
  // toggles so clicks never stall on shader compilation or churn Liquid Glass composited layers.
  const [warm, setWarm] = useState(false);
  const [lastLightPhase, setLastLightPhase] = useState<LightPhase>('thinking');
  const activeLightPhase: LightPhase | null = phase
    ? pending
      ? 'thinking'
      : phase === 'paused'
        ? 'hold'
        : 'user'
    : null;
  if (activeLightPhase && activeLightPhase !== lastLightPhase) {
    setLastLightPhase(activeLightPhase);
  }
  if (phase && !warm) {
    setWarm(true);
  }
  const prewarm = () => {
    if (!disabled && !warm) setWarm(true);
  };
  return (
    <>
      <ItemContextMenu
        menu={
          ask ? (
            <ItemMenuItem onSelect={ask}>{t('ask.title')}</ItemMenuItem>
          ) : phase ? (
            <>
              {!pending && (
                <ItemMenuItem onSelect={pause}>
                  {t(phase === 'paused' ? 'ask.resume' : 'ask.pause')}
                </ItemMenuItem>
              )}
              <ItemMenuItem onSelect={cancel}>{t('cancel')}</ItemMenuItem>
            </>
          ) : null
        }
      >
        <IconButton
          variant="glass-ghost"
          className="voice-orb"
          tooltipSide="top"
          disabled={disabled}
          label={phase ? t('finish') : t('dictate')}
          aria-keyshortcuts={DICTATION_ACCELERATOR}
          aria-description={ask ? t('ask.shortcut') : undefined}
          onPointerEnter={prewarm}
          onFocus={prewarm}
          onKeyDown={(event) => {
            if ((ask || phase) && event.shiftKey && event.key === 'F10') {
              event.preventDefault();
              const rect = event.currentTarget.getBoundingClientRect();
              event.currentTarget.dispatchEvent(
                new MouseEvent('contextmenu', {
                  bubbles: true,
                  cancelable: true,
                  clientX: rect.left + rect.width / 2,
                  clientY: rect.top + rect.height / 2,
                }),
              );
            }
          }}
          aria-pressed={Boolean(phase)}
          onMouseDown={(event) => event.preventDefault()}
          onClick={toggle}
        >
          <Mic />
          {(warm || Boolean(phase)) && (
            <CallLight
              compact
              visible={Boolean(phase)}
              phase={activeLightPhase ?? lastLightPhase}
              level={level}
            />
          )}
        </IconButton>
      </ItemContextMenu>
      <output className="sr-only">{phase ? t(`phase.${phase}`) : ''}</output>
    </>
  );
}
