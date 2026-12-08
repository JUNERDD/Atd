import { useEffect } from 'react';
import { useRecordHotkeys } from 'react-hotkeys-hook';
import { SELECTION_TOOLBAR_KEYS, type SelectionToolbarKey } from '../../client/settings-contract';
import { rendererPlatform } from '../../window-state';
import { useRecordingBoundaries } from './use-recording-boundaries';
import { useRecordingSession } from './use-recording-session';

/** The recorder's modifier tokens (`useRecordHotkeys`) that name an activation key. */
const MAC_KEYS: Readonly<Record<string, string>> = {
  alt: 'option',
  meta: 'command',
  shift: 'shift',
};
const WINDOWS_KEYS: Readonly<Record<string, string>> = {
  alt: 'option',
  ctrl: 'control',
  shift: 'shift',
};

/** Match the platform's modifiers against the wire contract before recording them. */
export function activationKeysFromTokens(
  tokens: readonly string[],
  platform = rendererPlatform(),
  supported: readonly string[] = SELECTION_TOOLBAR_KEYS,
): string[] | null {
  const mapping = platform === 'win32' ? WINDOWS_KEYS : MAC_KEYS;
  const keys = tokens.map((token) => (Object.hasOwn(mapping, token) ? mapping[token] : undefined));
  if (keys.some((key) => key === undefined || !supported.includes(key))) return null;
  return supported.filter((key) => keys.includes(key));
}

/** A finished recording: the combination in contract order, or a key it cannot hold. */
export type ActivationCapture = { keys: SelectionToolbarKey[] } | { invalid: true };

/**
 * Records the selection toolbar's activation keys. Unlike an app shortcut it has no final key:
 * the recording ends once every key is released, with each key that was down meanwhile, so this
 * recorder intentionally collects keys across the gesture. The platform decides which keys can
 * be held while selecting; any other key ends the capture as invalid.
 */
export function useActivationKeysCapture(
  onCapture: (capture: ActivationCapture) => void,
  onUnavailable?: () => void,
) {
  const [keys, { start: startRecorder, stop: stopRecorder, resetKeys, isRecording }] =
    useRecordHotkeys(false, ['tab', 'escape']);
  const { start, stop, cancel, isActive, isPending, preparing } = useRecordingSession({
    start: startRecorder,
    stop: () => {
      stopRecorder();
      resetKeys();
    },
    ...(onUnavailable ? { onUnavailable } : {}),
  });
  useRecordingBoundaries(isRecording || preparing, cancel, isPending);
  useEffect(() => {
    if (!isRecording || keys.size === 0) return;
    const pressed = activationKeysFromTokens([...keys]);
    const finish = () => {
      if (!isActive()) return;
      stop();
      onCapture(
        pressed
          ? { keys: SELECTION_TOOLBAR_KEYS.filter((key) => pressed.includes(key)) }
          : { invalid: true },
      );
    };
    if (!pressed) {
      finish();
      return;
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (!event.altKey && !event.metaKey && !event.shiftKey && !event.ctrlKey) finish();
    };
    window.addEventListener('keyup', onKeyUp, true);
    return () => window.removeEventListener('keyup', onKeyUp, true);
  }, [isActive, isRecording, keys, onCapture, stop]);
  return { recording: isRecording, start, cancel };
}
