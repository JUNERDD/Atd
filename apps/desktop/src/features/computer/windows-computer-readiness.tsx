import { AppWindow, Monitor } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useWindowsReadiness, windowsStatus } from '../diagnostics/windows-readiness';
import { WindowsReadinessRefresh, WindowsUipiRow } from '../diagnostics/windows-readiness-rows';
import { StatusRow } from './status-row';

export function WindowsComputerReadiness() {
  const { t } = useTranslation('settings');
  const { t: tCommon } = useTranslation('common');
  const readiness = useWindowsReadiness();
  return (
    <>
      {(
        [
          ['uia', AppWindow],
          ['capture', Monitor],
        ] as const
      ).map(([name, Icon]) => (
        <StatusRow
          key={name}
          stackAction
          anchor={`computer-${name}`}
          icon={<Icon aria-hidden="true" />}
          title={t(`computer.windows.${name}.title`)}
          description={t(`computer.windows.${name}.description`)}
          note={tCommon(
            `windowsReadiness.${windowsStatus(readiness.check(name), readiness.checking)}`,
          )}
        />
      ))}
      <WindowsUipiRow readiness={readiness} />
      <WindowsReadinessRefresh readiness={readiness} />
    </>
  );
}
