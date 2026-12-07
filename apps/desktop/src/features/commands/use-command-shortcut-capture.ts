import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { rendererPlatform } from '../../window-state';
import { useShortcutCapture } from '../settings/use-shortcut-capture';

/**
 * Records a command shortcut, for the editor's field and the list row alike. A completed chord
 * or modifier double-tap goes to `onRecorded`; an invalid attempt stays as an error until the
 * next recording starts or the field loses focus.
 */
export function useCommandShortcutCapture(onRecorded: (shortcut: string) => void) {
  const { t } = useTranslation('commands');
  const { t: tCommon } = useTranslation('common');
  const platform = rendererPlatform();
  const [failure, setFailure] = useState<'invalid' | 'unavailable' | null>(null);
  const capture = useShortcutCapture({
    doubleTap: true,
    onStart: () => setFailure(null),
    onCancel: () => setFailure(null),
    onUnavailable: () => {
      if (platform === 'win32') setFailure('unavailable');
    },
    onRecorded: (shortcut) => {
      if (
        !shortcut ||
        !shortcut.includes('+') ||
        (shortcut.startsWith('Shift+') && shortcut.split('+').length === 2)
      ) {
        setFailure('invalid');
        return;
      }
      onRecorded(shortcut);
    },
  });
  const error =
    failure === 'unavailable'
      ? tCommon('shortcuts.recordingUnavailable')
      : failure === 'invalid'
        ? t('shortcut.error')
        : '';
  return { capture, platform, error };
}
