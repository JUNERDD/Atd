import { Mic, Monitor, ScanText } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Card } from '@atd/ui/components/card';
import { ItemGroup } from '@atd/ui/components/item';
import { StatusRow } from '../computer/status-row';
import { useWindowsReadiness, windowsStatus } from '../diagnostics/windows-readiness';
import { canOpenOcrLanguageSettings, windowsOcrReason } from '../diagnostics/windows-ocr-readiness';
import {
  WindowsReadinessRefresh,
  WindowsSettingsAction,
  WindowsUipiRow,
} from '../diagnostics/windows-readiness-rows';
import { OnboardingStep } from './onboarding-step';
import type { StepRenderProps } from './onboarding-types';

export function WindowsReadinessStep({ focusHeading, saveProgress }: StepRenderProps) {
  const { t } = useTranslation(['onboarding', 'diagnostics']);
  const { t: tCommon } = useTranslation('common');
  const readiness = useWindowsReadiness();
  const webview = readiness.check('webview2');
  const version = webview?.metrics.find((metric) => metric.key === 'version')?.value;
  const status = (name: 'webview2' | 'microphone') =>
    tCommon(`windowsReadiness.${windowsStatus(readiness.check(name), readiness.checking)}`);
  const ocr = readiness.check('ocrLanguages');
  const ocrReason = windowsOcrReason(ocr);
  const ocrStatus = windowsStatus(
    ocr?.status === 'pass' && !ocrReason ? undefined : ocr,
    readiness.checking,
  );

  return (
    <OnboardingStep
      title={t('windowsReadiness.title')}
      description={t('windowsReadiness.description')}
      focusHeading={focusHeading}
    >
      <Card size="sm" className="settings-card">
        <ItemGroup aria-label={t('windowsReadiness.title')}>
          <StatusRow
            stackAction
            icon={<Monitor aria-hidden="true" />}
            title={t('windowsReadiness.webview2.title')}
            description={t('windowsReadiness.webview2.description')}
            note={status('webview2')}
            detail={version ? tCommon('windowsReadiness.version', { version }) : undefined}
          />
          <StatusRow
            stackAction
            icon={<Mic aria-hidden="true" />}
            title={t('windowsReadiness.microphone.title')}
            description={t('windowsReadiness.microphone.description')}
            note={status('microphone')}
            action={
              readiness.check('microphone')?.status !== 'pass' && (
                <WindowsSettingsAction
                  name="microphone"
                  title={t('windowsReadiness.microphone.title')}
                  beforeOpen={saveProgress}
                />
              )
            }
          />
          <WindowsUipiRow readiness={readiness} />
          <StatusRow
            stackAction
            icon={<ScanText aria-hidden="true" />}
            title={t('windowsReadiness.ocrLanguages.title')}
            description={t(ocrReason ?? 'windowsReadiness.ocrLanguages.description')}
            note={tCommon(`windowsReadiness.${ocrStatus}`)}
            action={
              canOpenOcrLanguageSettings(ocr) && (
                <WindowsSettingsAction
                  name="ocrLanguages"
                  title={t('windowsReadiness.ocrLanguages.title')}
                  beforeOpen={saveProgress}
                />
              )
            }
          />
          <WindowsReadinessRefresh readiness={readiness} />
        </ItemGroup>
      </Card>
    </OnboardingStep>
  );
}

export function WindowsStartupCard({ saveProgress }: { saveProgress: () => Promise<void> }) {
  const { t } = useTranslation('onboarding');
  const { t: tCommon } = useTranslation('common');
  const readiness = useWindowsReadiness();
  const startup = readiness.check('startup');
  const title = t('windowsReadiness.startup.title');
  const enabled =
    startup?.status === 'pass'
      ? startup.metrics.find(({ key }) => key === 'enabled')?.value
      : undefined;
  // A successful check without a boolean value cannot establish the startup state.
  const status = windowsStatus(
    startup?.status === 'pass' ? undefined : startup,
    readiness.checking,
  );
  let note = tCommon(`windowsReadiness.${status}`);
  if (enabled === 'true') note = t('windowsReadiness.startup.enabled');
  if (enabled === 'false') note = t('windowsReadiness.startup.disabled');
  return (
    <Card size="sm" className="settings-card">
      <ItemGroup aria-label={title}>
        <StatusRow
          stackAction
          icon={<Monitor aria-hidden="true" />}
          title={title}
          description={t('windowsReadiness.startup.description')}
          note={note}
          action={<WindowsSettingsAction name="startup" title={title} beforeOpen={saveProgress} />}
        />
        <WindowsReadinessRefresh readiness={readiness} />
      </ItemGroup>
    </Card>
  );
}
