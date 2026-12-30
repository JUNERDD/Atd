import { useState } from 'react';
import { ArrowUpRight, Eye, Info } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import { Card } from '@atd/ui/components/card';
import {
  Item,
  ItemActions,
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
import { useSettingsSectionExit } from './settings-navigation';
import { SettingsSwitchRow } from './settings-switch-row';
import { TelemetryPreviewDialog } from './telemetry-preview-dialog';
import {
  TELEMETRY_DISABLED_KEYS,
  isEnvDisabledReason,
  useTelemetryStatus,
} from './use-telemetry-status';

/** Runs one telemetry switch save with its own pending flag and section-scoped error. */
function useTelemetrySaving(failedMessage: string) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  useSettingsSectionExit(() => setError(undefined));

  async function run(save: () => Promise<unknown>) {
    if (pending) return;
    setError(undefined);
    setPending(true);
    try {
      await save();
    } catch (reason) {
      setError(reason instanceof Error && reason.message ? reason.message : failedMessage);
    }
    setPending(false);
  }

  return { pending, error, run };
}

/**
 * General › Privacy & telemetry: opt-in usage and crash toggles, live environment/build status
 * notices from `/v1/telemetry/status`, sample payload preview modal, and Privacy Policy link.
 */
export function TelemetrySettings({ snapshot }: { snapshot: SettingsSnapshot | null }) {
  const { t, i18n } = useTranslation('settings');
  const [previewOpen, setPreviewOpen] = useState(false);

  const saveUsage = window.desktop?.settings.setTelemetryUsageEnabled;
  const saveCrash = window.desktop?.settings.setTelemetryCrashEnabled;
  const usageSaving = useTelemetrySaving(t('telemetry.usage.saveFailed'));
  const crashSaving = useTelemetrySaving(t('telemetry.crash.saveFailed'));
  const usageEnabled = snapshot?.telemetryUsageEnabled ?? DEFAULT_TELEMETRY_USAGE_ENABLED;
  const crashEnabled = snapshot?.telemetryCrashEnabled ?? DEFAULT_TELEMETRY_CRASH_ENABLED;

  const telemetryStatus = useTelemetryStatus(
    snapshot?.telemetryUsageEnabled,
    snapshot?.telemetryCrashEnabled,
  );
  const { status } = telemetryStatus;
  const disabledReason = status?.effectiveDisabledReason ?? null;
  const envVetoed = isEnvDisabledReason(disabledReason);
  const privacyUrl = privacyPolicyUrl(i18n.language);

  const statusNotice =
    envVetoed && disabledReason
      ? TELEMETRY_DISABLED_KEYS[disabledReason]
      : status?.debugLocalOnly
        ? {
            title: 'telemetry.status.debugLocalOnly.title' as const,
            description: 'telemetry.status.debugLocalOnly.description' as const,
          }
        : disabledReason
          ? TELEMETRY_DISABLED_KEYS[disabledReason]
          : null;

  function handlePreviewOpenChange(nextOpen: boolean) {
    setPreviewOpen(nextOpen);
    if (nextOpen) telemetryStatus.refresh();
  }

  function openPrivacyPolicy(url: string) {
    void window.desktop?.agent.openLink(url).catch(showErrorToast);
  }

  return (
    <section className="settings-shortcut-group" aria-labelledby="settings-telemetry-group">
      <h3 id="settings-telemetry-group" className="settings-section-title">
        {t('telemetry.title')}
      </h3>
      <Card size="sm" className="settings-card">
        <ItemGroup>
          <SettingsSwitchRow
            id="settings-telemetry-usage"
            anchor="settings-telemetry-usage"
            title={t('telemetry.usage.title')}
            description={t('telemetry.usage.description')}
            checked={usageEnabled}
            disabled={!snapshot || !saveUsage || (envVetoed && !usageEnabled)}
            pending={usageSaving.pending}
            note={usageSaving.error}
            onCheckedChange={(enabled) => {
              if (enabled && envVetoed) return;
              if (saveUsage) void usageSaving.run(() => saveUsage(enabled));
            }}
          />
          <SettingsSwitchRow
            id="settings-telemetry-crash"
            anchor="settings-telemetry-crash"
            title={t('telemetry.crash.title')}
            description={t('telemetry.crash.description')}
            checked={crashEnabled}
            disabled={!snapshot || !saveCrash || (envVetoed && !crashEnabled)}
            pending={crashSaving.pending}
            note={crashSaving.error}
            onCheckedChange={(enabled) => {
              if (enabled && envVetoed) return;
              if (saveCrash) void crashSaving.run(() => saveCrash(enabled));
            }}
          />
          {statusNotice && (
            <Item asChild size="sm" className="settings-card-row">
              <li>
                <ItemMedia variant="icon">
                  <Info aria-hidden="true" className="text-muted-foreground" />
                </ItemMedia>
                <ItemContent className="min-w-[min(160px,100%)]">
                  <ItemTitle className="whitespace-normal">{t(statusNotice.title)}</ItemTitle>
                  <ItemDescription className="whitespace-normal">
                    {t(statusNotice.description)}
                  </ItemDescription>
                </ItemContent>
              </li>
            </Item>
          )}
          <Item asChild size="sm" className="settings-card-row">
            <li data-settings-anchor="settings-telemetry-preview">
              <ItemContent className="min-w-[min(200px,100%)]">
                <ItemTitle className="whitespace-normal">
                  {t('telemetry.preview.rowTitle')}
                </ItemTitle>
                <ItemDescription className="whitespace-normal">
                  {t('telemetry.preview.rowDescription')}
                </ItemDescription>
              </ItemContent>
              <ItemActions className="ml-auto flex-wrap justify-end">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => handlePreviewOpenChange(true)}
                >
                  <Eye data-icon="inline-start" aria-hidden="true" />
                  {t('telemetry.preview.action')}
                </Button>
                <Button asChild variant="link" size="sm">
                  <a
                    href={privacyUrl}
                    title={privacyUrl}
                    onClick={(event) => {
                      event.preventDefault();
                      openPrivacyPolicy(privacyUrl);
                    }}
                  >
                    {t('telemetry.privacyPolicy')}
                    <ArrowUpRight data-icon="inline-end" aria-hidden="true" />
                  </a>
                </Button>
              </ItemActions>
            </li>
          </Item>
        </ItemGroup>
      </Card>
      <TelemetryPreviewDialog
        open={previewOpen}
        onOpenChange={handlePreviewOpenChange}
        status={telemetryStatus.status}
        loading={telemetryStatus.loading}
        error={telemetryStatus.error}
        onRefresh={telemetryStatus.refresh}
      />
    </section>
  );
}
