import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { isComposingKey } from '@atd/ui/lib/ime';
import { showErrorToast } from '../../components/toast-store';
import type { VoicePhase } from '../../client/voice-contract';
import { matchesAccelerator } from '../../lib/shortcuts';
import { isWindowVisible, onPageVisibilityChange } from '../../window-state';
import type { useComposerEditor } from '../composer-editor/use-composer-editor';
import { Dictation, resumeSpeech, selectsChip } from '../composer-editor/dictation';
import type { ComposerDraft } from '../composer-editor/draft';
import { clipboardText } from '../composer-editor/input-filters';
import { VoiceChannel } from './channel';

type Active = { editor: Dictation; channel: VoiceChannel };

/** Shared accelerator for toggling composer dictation (`matchesAccelerator` & ARIA metadata). */
export const DICTATION_ACCELERATOR = 'Alt+D';

export function useDictation(
  editor: ReturnType<typeof useComposerEditor>,
  draftKey: string,
  disabled: boolean,
) {
  const { t } = useTranslation('voice');
  const active = useRef<Active | null>(null);
  const levelRef = useRef(0);
  const getLevel = useCallback(() => levelRef.current, []);
  const [phase, setPhase] = useState<VoicePhase | null>(null);
  const [preview, setPreview] = useState<ComposerDraft | null>(null);

  function clear(keep = false) {
    const capture = active.current;
    if (!capture) return;
    active.current = null;
    capture.channel.close('cancel');
    capture.editor.close(keep);
    setPhase(null);
    levelRef.current = 0;
  }
  function toggle() {
    const voice = window.desktop?.voice;
    const view = editor.currentView();
    if (disabled || !voice || !view || view.state.readOnly || !isWindowVisible()) return;
    if (active.current) {
      if (phase === 'preparing' || phase === 'finalizing') clear();
      else {
        setPhase('finalizing');
        active.current.channel.control('finish');
      }
      return;
    }
    if (view.compositionStarted) return;
    resumeSpeech(view);
    if (selectsChip(view)) return showErrorToast(t('selectText'));
    setPhase('preparing');
    const input = new Dictation(view, draftKey, setPreview, () => clear());
    const channel = new VoiceChannel(
      voice,
      (event) => {
        if (!input.current) {
          clear();
          return;
        }
        switch (event.kind) {
          case 'phase':
            setPhase(event.phase);
            return;
          case 'level':
            levelRef.current = event.level;
            return;
          case 'preview':
          case 'final': {
            const final = event.kind === 'final';
            const text = clipboardText(event.text);
            // Release the native session promptly, but keep the pending edit bound
            // to this draft until the user finishes choosing an IME candidate.
            if (final) {
              setPhase('finalizing');
              levelRef.current = 0;
              channel.close('delivered');
            } else {
              setPhase(event.phase);
            }
            input.whenReady(() => {
              if (active.current?.editor !== input) return;
              if (!input.current || !isWindowVisible()) return clear();
              if (!input.snapshot(text)) {
                clear();
                showErrorToast(t('limit'));
                return;
              }
              if (final) clear(Boolean(text.trim()));
            });
            return;
          }
          case 'error':
            clear();
            showErrorToast(event.text || t('failed'));
            return;
          case 'closed':
            clear();
            return;
          case 'playback':
          case 'action':
          case 'frame':
            return;
        }
      },
      (error) => {
        clear();
        showErrorToast(error);
      },
    );
    active.current = { editor: input, channel };
    void channel.start(input.target);
  }

  const clearIfDisabled = useEffectEvent(() => {
    if (disabled) clear();
  });
  useLayoutEffect(() => {
    clearIfDisabled();
  }, [disabled]);

  const handleKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.repeat ||
      isComposingKey(event) ||
      editor.currentView()?.compositionStarted
    )
      return;
    if (event.key === 'Escape' && active.current) {
      event.preventDefault();
      event.stopPropagation();
      clear();
      return;
    }
    if (
      !disabled &&
      matchesAccelerator(event, DICTATION_ACCELERATOR, window.desktop?.platform ?? 'web') &&
      editor.currentView()?.hasFocus
    ) {
      event.preventDefault();
      toggle();
    }
  });
  const handleVisibility = useEffectEvent(() => {
    if (!isWindowVisible()) clear();
  });
  useEffect(() => {
    const key = (event: KeyboardEvent) => handleKeyDown(event);
    const visibility = () => handleVisibility();
    const unlisten = onPageVisibilityChange(visibility);
    window.addEventListener('keydown', key, true);
    return () => {
      unlisten();
      window.removeEventListener('keydown', key, true);
    };
  }, []);

  const clearOnSwitch = useEffectEvent(() => clear());
  useLayoutEffect(
    () => () => {
      clearOnSwitch();
    },
    [draftKey],
  );
  function sendVisible() {
    if (!active.current) return false;
    if (editor.currentView()?.compositionStarted) return true;
    flushSync(() => clear(true));
    editor.sendCurrent();
    return true;
  }
  return {
    phase,
    level: getLevel,
    preview,
    toggle,
    sendVisible,
    cancel: () => clear(),
    pause: () => active.current?.channel.control(phase === 'paused' ? 'resume' : 'pause'),
  };
}
