import { useId, useState } from 'react';
import { ArrowUpRight, Info } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import { Card } from '@atd/ui/components/card';
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from '@atd/ui/components/item';
import {
  DEFAULT_TELEMETRY_CRASH_ENABLED,
  DEFAULT_TELEMETRY_USAGE_ENABLED,
  type SettingsSnapshot,
} from '../../client/settings-contract';
import { privacyPolicyUrl } from '../../client/telemetry';
import { showErrorToast } from '../../components/toast-store';
import { SettingsSwitchRow } from '../settings/settings-switch-row';
import {
  TELEMETRY_DISABLED_KEYS,
  isEnvDisabledReason,
  useTelemetryStatus,
} from '../settings/use-telemetry-status';

/**
 * Opt-in Privacy & Telemetry card on onboarding Step 7 (`FinishStep`). Both switches start off by
 * default, reflect live settings from the snapshot, and persist immediately through `/v1/settings`.
 */
export function OnboardingTelemetryCard({ snapshot }: { snapshot: SettingsSnapshot | null }) {
  const { t, i18n } = useTranslation('onboarding');
  const { t: tSettings } = useTranslation('settings');
  const headingId = useId();
  const [usagePending, setUsagePending] = useState(false);
  const [crashPending, setCrashPending] = useState(false);
  const [usageError, setUsageError] = useState<string>();
  const [crashError, setCrashError] = useState<string>();

  const saveUsage = window.desktop?.settings.setTelemetryUsageEnabled;
  const saveCrash = window.desktop?.settings.setTelemetryCrashEnabled;
  const usageEnabled = snapshot?.telemetryUsageEnabled ?? DEFAULT_TELEMETRY_USAGE_ENABLED;
  const crashEnabled = snapshot?.telemetryCrashEnabled ?? DEFAULT_TELEMETRY_CRASH_ENABLED;
  const { status } = useTelemetryStatus(usageEnabled, crashEnabled);
  const disabledReason = status?.effectiveDisabledReason ?? null;
  const envVetoed = isEnvDisabledReason(disabledReason);
  const envNotice = envVetoed && disabledReason ? TELEMETRY_DISABLED_KEYS[disabledReason] : null;
  const privacyUrl = privacyPolicyUrl(i18n.language);

  async function toggleUsage(next: boolean) {
    if (!saveUsage || usagePending || (next && envVetoed)) return;
    setUsageError(undefined);
    setUsagePending(true);
    try {
      await saveUsage(next);
    } catch (reason) {
      setUsageError(
        reason instanceof Error && reason.message
          ? reason.message
          : t('finish.telemetry.saveFailed'),
      );
    }
    setUsagePending(false);
  }

  async function toggleCrash(next: boolean) {
    if (!saveCrash || crashPending || (next && envVetoed)) return;
    setCrashError(undefined);
    setCrashPending(true);
    try {
      await saveCrash(next);
    } catch (reason) {
      setCrashError(
        reason instanceof Error && reason.message
          ? reason.message
          : t('finish.telemetry.saveFailed'),
      );
    }
    setCrashPending(false);
  }

  function openPrivacyPolicy(url: string) {
    void window.desktop?.agent.openLink(url).catch(showErrorToast);
  }

  return (
    <div className="guide-group">
      <h2 id={headingId} className="settings-section-title">
        {t('finish.telemetry.label')}
      </h2>
      <Card size="sm" className="settings-card">
        <ItemGroup aria-labelledby={headingId}>
          <SettingsSwitchRow
            id="onboarding-telemetry-usage"
            title={t('finish.telemetry.usageTitle')}
            description={t('finish.telemetry.usageDescription')}
            checked={usageEnabled}
            disabled={!snapshot || !saveUsage || (envVetoed && !usageEnabled)}
            pending={usagePending}
            note={usageError}
            onCheckedChange={(next) => void toggleUsage(next)}
          />
          <SettingsSwitchRow
            id="onboarding-telemetry-crash"
            title={t('finish.telemetry.crashTitle')}
            description={t('finish.telemetry.crashDescription')}
            checked={crashEnabled}
            disabled={!snapshot || !saveCrash || (envVetoed && !crashEnabled)}
            pending={crashPending}
            note={crashError}
            onCheckedChange={(next) => void toggleCrash(next)}
          />
          {envNotice && (
            <Item asChild size="sm" className="settings-card-row">
              <li>
                <ItemMedia variant="icon">
                  <Info aria-hidden="true" className="text-muted-foreground" />
                </ItemMedia>
                <ItemContent className="min-w-[min(160px,100%)]">
                  <ItemTitle className="whitespace-normal">{tSettings(envNotice.title)}</ItemTitle>
                  <ItemDescription className="whitespace-normal">
                    {tSettings(envNotice.description)}
                  </ItemDescription>
                </ItemContent>
              </li>
            </Item>
          )}
        </ItemGroup>
      </Card>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-1">
        <p className="min-w-0 text-xs text-muted-foreground">
          {t('finish.telemetry.privacyPromise')}
        </p>
        <Button asChild variant="link" size="xs" className="h-auto px-0">
          <a
            href={privacyUrl}
            title={privacyUrl}
            onClick={(event) => {
              event.preventDefault();
              openPrivacyPolicy(privacyUrl);
            }}
          >
            {t('finish.telemetry.privacyPolicy')}
            <ArrowUpRight data-icon="inline-end" aria-hidden="true" />
          </a>
        </Button>
      </div>
    </div>
  );
}
