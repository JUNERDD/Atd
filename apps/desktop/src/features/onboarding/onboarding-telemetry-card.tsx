import { useId } from 'react';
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
import type { SettingsSnapshot } from '../../client/settings-contract';
import { privacyPolicyUrl } from '../../client/telemetry';
import { showErrorToast } from '../../components/toast-store';
import { statusOverviewCopy } from '../settings/telemetry-preview-copy';
import { TelemetrySwitches } from '../settings/telemetry-switches';
import { isEnvDisabledReason, useTelemetryStatus } from '../settings/use-telemetry-status';

export function OnboardingTelemetryCard({ snapshot }: { snapshot: SettingsSnapshot | null }) {
  const { t, i18n } = useTranslation('onboarding');
  const { t: tSettings } = useTranslation('settings');
  const headingId = useId();
  const { status } = useTelemetryStatus(snapshot);
  const disabledReason = status?.effectiveDisabledReason ?? null;
  const envVetoed = isEnvDisabledReason(disabledReason);
  const envNotice =
    status && (disabledReason || status.debugLocalOnly)
      ? statusOverviewCopy(status, tSettings)
      : null;
  const privacyUrl = privacyPolicyUrl(i18n.language);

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
          <TelemetrySwitches surface="onboarding" snapshot={snapshot} vetoed={envVetoed} />
          {envNotice && (
            <Item asChild size="sm" className="settings-card-row">
              <li>
                <ItemMedia variant="icon">
                  <Info aria-hidden="true" className="text-muted-foreground" />
                </ItemMedia>
                <ItemContent className="min-w-[min(160px,100%)]">
                  <ItemTitle className="whitespace-normal">{envNotice.title}</ItemTitle>
                  <ItemDescription className="whitespace-normal">
                    {envNotice.description}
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
