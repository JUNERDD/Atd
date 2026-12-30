import { useState } from 'react';
import { CircleAlert, RefreshCw, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  TELEMETRY_KINDS,
  type TelemetryKind,
  type TelemetryStatusResponse,
} from '@atd/agent-contracts';
import { Badge } from '@atd/ui/components/badge';
import { Button } from '@atd/ui/components/button';
import { Card } from '@atd/ui/components/card';
import { ItemGroup } from '@atd/ui/components/item';
import { Spinner } from '@atd/ui/components/spinner';
import { useCompositionQuery } from '@atd/ui/lib/ime';
import { IconButton } from '../../components/icon-button';
import { LoadingPlaceholder } from '../../components/loading-placeholder';
import { SettingsHeading } from './settings-heading';
import { TelemetryPreviewShapes } from './settings-section-placeholders';
import { SettingsSearchField } from './settings-search-field';
import { TelemetryRow } from './telemetry-row';
import { TelemetryFacts } from './telemetry-facts';
import { TelemetryFields, FieldList, type CatalogSection } from './telemetry-fields';
import { fieldGroups, metricGroups, type Category } from './telemetry-field-catalog';
import {
  channelBadge,
  isLocalDebugMode,
  isSendingToNetwork,
  statusOverviewCopy,
} from './telemetry-preview-copy';
import { TelemetrySampleDetail } from './telemetry-sample-detail';
import { PREVIEW_LIMIT, TelemetrySampleList } from './telemetry-sample-list';
import { recentSamples, sampleId } from './telemetry-sample-copy';
import type { TelemetryStatusState } from './use-telemetry-status';
import './telemetry-preview.css';

function SharingDetails({ status }: { status: TelemetryStatusResponse }) {
  const { t } = useTranslation('settings');
  const { title, description } = statusOverviewCopy(status, t);
  const sending = isSendingToNetwork(status);
  const localOnly = isLocalDebugMode(status);
  const host = status.endpointHost;

  const destination =
    sending || localOnly || !host
      ? t('telemetry.preview.destination.label')
      : t('telemetry.preview.destination.configuredTarget');

  function badge(kind: TelemetryKind) {
    const { tone, key } = channelBadge(status, kind);
    return (
      <Badge variant="status" tone={tone}>
        {t(key)}
      </Badge>
    );
  }

  return (
    <>
      <div className="telemetry-heading">
        <SettingsHeading
          subpage
          title={t('telemetry.preview.sharing')}
          description={description}
          backLabel={t('telemetry.preview.backToSamples')}
        />
      </div>
      <div className="settings-shortcut-groups">
        <TelemetryFacts
          title={title}
          values={[
            ...TELEMETRY_KINDS.map((kind): [string, React.ReactNode] => [
              t(`telemetry.${kind}.title`),
              badge(kind),
            ]),
            [
              destination,
              localOnly ? (
                t('telemetry.preview.destination.localOnly')
              ) : host ? (
                <code>{host}</code>
              ) : (
                t('telemetry.preview.destination.unconfigured')
              ),
            ],
          ]}
        />
      </div>
    </>
  );
}

export type TelemetryDetail =
  | { page: 'sharing' }
  | { page: CatalogSection; category: Category; query: string }
  | { page: 'sample'; id: string };

type PreviewProps = TelemetryStatusState & {
  detail: TelemetryDetail | null;
  onOpen: (next: TelemetryDetail) => void;
};

export function TelemetryPreviewPage({
  status,
  loading,
  error,
  refresh,
  detail,
  onOpen,
}: PreviewProps) {
  const { t, i18n } = useTranslation('settings');
  const available = Boolean(window.desktop?.telemetry);
  const search = useCompositionQuery();
  const [limit, setLimit] = useState(PREVIEW_LIMIT);
  const query = search.query.trim().toLowerCase();
  if (detail) {
    if (detail.page === 'sharing') {
      if (status) return <SharingDetails status={status} />;
    } else if (detail.page === 'sample') {
      const record = status?.recentSamples.find((sample) => sampleId(sample) === detail.id);
      if (record) return <TelemetrySampleDetail sample={record} />;
    } else {
      const catalog =
        detail.page === 'metrics'
          ? metricGroups(detail.query, t)
          : fieldGroups(status?.allowedFields ?? [], detail.query, t);
      const group = catalog.find((item) => item.id === detail.category);
      if (group)
        return (
          <>
            <div className="telemetry-heading">
              <SettingsHeading
                subpage
                title={group.title}
                description={
                  detail.query
                    ? t('telemetry.preview.filtered', { query: detail.query })
                    : group.description
                }
                backLabel={t('telemetry.preview.backToSamples')}
              />
            </div>
            <section className="settings-shortcut-group mt-4">
              <h3 className="settings-section-title">
                {t(`telemetry.preview.counts.${detail.page}`, { count: group.entries.length })}
              </h3>
              <FieldList group={group} />
            </section>
          </>
        );
    }
    return (
      <SettingsHeading
        subpage
        title={t('telemetry.preview.title')}
        backLabel={t('telemetry.preview.backToSamples')}
        description={loading ? t('telemetry.preview.loading') : t('telemetry.preview.unavailable')}
      />
    );
  }

  const groups = fieldGroups(status?.allowedFields ?? [], query, t);
  const metrics = metricGroups(query, t);
  const samples = recentSamples(status?.recentSamples ?? [], i18n.language, t).filter(
    ({ searchText }) => searchText.includes(query),
  );
  return (
    <>
      <div className="telemetry-heading">
        <SettingsHeading
          subpage
          title={t('telemetry.preview.title')}
          backLabel={t('telemetry.preview.back')}
          description={t('telemetry.preview.description')}
        >
          <SettingsSearchField
            search={search}
            aria-label={t('telemetry.preview.search')}
            placeholder={t('telemetry.preview.search')}
            disabled={!status}
          />
          {available && (
            <IconButton
              label={t('telemetry.preview.refresh')}
              size="icon"
              className="bg-clip-border active:bg-(--ata-material-selected)"
              aria-busy={loading}
              aria-disabled={loading}
              onClick={() => {
                if (!loading) refresh();
              }}
            >
              {loading ? <Spinner aria-hidden="true" /> : <RefreshCw aria-hidden="true" />}
            </IconButton>
          )}
        </SettingsHeading>
      </div>
      <div className="settings-shortcut-groups">
        {(error || !available) && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="settings-inline-error" role="alert">
              <CircleAlert aria-hidden="true" />
              <span>
                {status ? t('telemetry.preview.refreshFailed') : t('telemetry.preview.loadFailed')}
              </span>
            </p>
            {available && (
              <Button type="button" variant="outline" size="sm" onClick={refresh}>
                {t('window.retry')}
              </Button>
            )}
          </div>
        )}
        {status ? (
          <>
            {(!query || samples.length > 0) && (
              <TelemetrySampleList
                status={status}
                samples={samples}
                limit={limit}
                onLimit={setLimit}
                onOpen={(id) => onOpen({ page: 'sample', id })}
              />
            )}
            <TelemetryFields
              section="fields"
              groups={groups}
              searching={Boolean(query)}
              onOpen={(category) => onOpen({ page: 'fields', category, query })}
            />
            <TelemetryFields
              section="metrics"
              groups={metrics}
              searching={Boolean(query)}
              onOpen={(category) => onOpen({ page: 'metrics', category, query })}
            />
            {query && !groups.length && !samples.length && !metrics.length && (
              <output className="py-5 text-center text-sm text-muted-foreground">
                {t('telemetry.preview.noMatches')}
              </output>
            )}
            {!query && (
              <Card size="sm" className="settings-card">
                <ItemGroup>
                  <TelemetryRow
                    icon={<ShieldCheck aria-hidden="true" />}
                    title={t('telemetry.preview.sharing')}
                    description={statusOverviewCopy(status, t).title}
                    onOpen={() => onOpen({ page: 'sharing' })}
                  />
                </ItemGroup>
              </Card>
            )}
          </>
        ) : loading ? (
          <LoadingPlaceholder className="gap-5" label={t('telemetry.preview.loading')}>
            <TelemetryPreviewShapes />
          </LoadingPlaceholder>
        ) : null}
      </div>
    </>
  );
}
