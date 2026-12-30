import { useState } from 'react';
import { ArrowUpRight, ChevronRight, Eye, FileText, LockKeyhole } from 'lucide-react';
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
import '../../components/open-row.css';
import type { SettingsPageTarget } from './settings-navigation';
import { TelemetrySwitches } from './telemetry-switches';
import { statusOverviewCopy } from './telemetry-preview-copy';
import { TelemetryPreviewPage, type TelemetryDetail } from './telemetry-preview-page';
import { useSettingsPageHistory } from './use-settings-page-history';
import {
  isEnvDisabledReason,
  useTelemetryStatus,
  type TelemetryStatusState,
} from './use-telemetry-status';

/** An enabled preference alone does not mean this build can send data. */
function PrivacySummary({ status, loading, error, refresh }: TelemetryStatusState) {
  const { t } = useTranslation('settings');
  function summary() {
    if (error || (!loading && !status))
      return {
        title: t('telemetry.status.unknown'),
        description: t('telemetry.preview.loadFailed'),
      };
    if (!status)
      return { title: t('telemetry.status.checking'), description: t('telemetry.description') };
    const overview = statusOverviewCopy(status, t);
    return status.effectiveDisabledReason || status.debugLocalOnly
      ? overview
      : { title: overview.title, description: t('telemetry.description') };
  }
  const { title, description } = summary();
  return (
    <header className="settings-privacy-summary">
      <LockKeyhole aria-hidden="true" />
      <div aria-live="polite" aria-atomic="true" aria-busy={loading}>
        <h2>{title}</h2>
        <p>{description}</p>
      </div>
      {error && (
        <Button size="sm" variant="outline" onClick={refresh}>
          {t('window.retry')}
        </Button>
      )}
    </header>
  );
}

const OVERVIEW = { page: 'overview' } as const;
const PREVIEW = { page: 'telemetryPreview' } as const;

export function PrivacySettings({
  snapshot,
  activePage,
}: {
  snapshot: SettingsSnapshot | null;
  activePage: SettingsPageTarget | null;
}) {
  const { t, i18n } = useTranslation('settings');
  const history = useSettingsPageHistory<typeof OVERVIEW | typeof PREVIEW | TelemetryDetail>(
    OVERVIEW,
  );
  const [linked, setLinked] = useState<number | null>(null);
  if (activePage?.section === 'privacy' && activePage.nonce !== linked) {
    setLinked(activePage.nonce);
    if (activePage.page === PREVIEW.page) history.reset(PREVIEW);
    else history.reset();
  }

  const telemetryStatus = useTelemetryStatus(
    snapshot,
    history.route.page === 'overview' ? 'overview' : 'telemetryPreview',
  );
  if (history.route.page !== 'overview') {
    return (
      <TelemetryPreviewPage
        key={linked}
        {...telemetryStatus}
        detail={history.route.page === 'telemetryPreview' ? null : history.route}
        onOpen={history.open}
      />
    );
  }

  const { status } = telemetryStatus;
  const disabledReason = status?.effectiveDisabledReason ?? null;
  const envVetoed = isEnvDisabledReason(disabledReason);
  const privacyUrl = privacyPolicyUrl(i18n.language);

  function openPrivacyPolicy(url: string) {
    void window.desktop?.agent.openLink(url).catch(showErrorToast);
  }

  return (
    <>
      <PrivacySummary {...telemetryStatus} />
      <div className="settings-shortcut-groups">
        <section className="settings-shortcut-group" aria-labelledby="settings-telemetry-group">
          <h3 id="settings-telemetry-group" className="settings-section-title">
            {t('telemetry.title')}
          </h3>
          <Card size="sm" className="settings-card">
            <ItemGroup>
              <TelemetrySwitches surface="settings" snapshot={snapshot} vetoed={envVetoed} />
            </ItemGroup>
          </Card>
        </section>
        <section className="settings-shortcut-group" aria-labelledby="settings-privacy-data">
          <h3 id="settings-privacy-data" className="settings-section-title">
            {t('telemetry.data')}
          </h3>
          <Card size="sm" className="settings-card">
            <ItemGroup>
              <Item asChild size="sm" className="settings-card-row open-row">
                <li>
                  <button
                    className="open-row-button"
                    type="button"
                    aria-labelledby="settings-samples-title"
                    aria-describedby="settings-samples-note"
                    onClick={() => history.open(PREVIEW)}
                  />
                  <ItemMedia variant="icon">
                    <Eye aria-hidden="true" />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle id="settings-samples-title" className="whitespace-normal">
                      {t('telemetry.preview.action')}
                    </ItemTitle>
                    <ItemDescription id="settings-samples-note" className="whitespace-normal">
                      {t('telemetry.preview.rowDescription')}
                    </ItemDescription>
                  </ItemContent>
                  <ChevronRight className="settings-panel-chevron" aria-hidden="true" />
                </li>
              </Item>
              <Item asChild size="sm" className="settings-card-row open-row">
                <li data-settings-anchor="settings-privacy-policy">
                  <a
                    className="open-row-button"
                    href={privacyUrl}
                    title={privacyUrl}
                    aria-labelledby="settings-privacy-policy-label"
                    onClick={(event) => {
                      event.preventDefault();
                      openPrivacyPolicy(privacyUrl);
                    }}
                  />
                  <ItemMedia variant="icon">
                    <FileText aria-hidden="true" />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle id="settings-privacy-policy-label" className="whitespace-normal">
                      {t('telemetry.privacyPolicy')}
                    </ItemTitle>
                  </ItemContent>
                  <ArrowUpRight className="settings-panel-chevron" aria-hidden="true" />
                </li>
              </Item>
            </ItemGroup>
          </Card>
        </section>
      </div>
    </>
  );
}
