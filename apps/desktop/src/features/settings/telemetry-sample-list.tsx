import { Inbox } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { TelemetryStatusResponse } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import { Card } from '@atd/ui/components/card';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@atd/ui/components/empty';
import { ItemGroup } from '@atd/ui/components/item';
import { TelemetryRow } from './telemetry-row';
import { activeChannels, isLocalDebugMode } from './telemetry-preview-copy';
import { CHANNEL_ICONS, sampleId, type recentSamples } from './telemetry-sample-copy';

function SamplesEmpty({ status }: { status: TelemetryStatusResponse }) {
  const { t } = useTranslation('settings');
  function explanation() {
    if (activeChannels(status).length) return t('telemetry.preview.samples.empty.active');
    if (status.effectiveDisabledReason === 'development_mode' && !isLocalDebugMode(status)) {
      return t('telemetry.preview.samples.empty.development');
    }
    if (status.effectiveDisabledReason && !isLocalDebugMode(status)) {
      return t('telemetry.preview.samples.empty.disabled');
    }
    return t('telemetry.preview.samples.empty.off');
  }
  return (
    <Empty className="gap-2 border-0 px-5 py-5">
      <EmptyHeader className="gap-1">
        <Inbox className="mb-1 size-6 text-muted-foreground" aria-hidden="true" />
        <EmptyTitle className="text-sm font-medium">
          {t('telemetry.preview.samples.empty.title')}
        </EmptyTitle>
        <EmptyDescription className="text-xs/relaxed">{explanation()}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

export const PREVIEW_LIMIT = 3;
const PAGE_SIZE = 20;

export function TelemetrySampleList({
  status,
  samples,
  limit,
  onLimit,
  onOpen,
}: {
  status: TelemetryStatusResponse;
  samples: ReturnType<typeof recentSamples>;
  limit: number;
  onLimit: (limit: number) => void;
  onOpen: (id: string) => void;
}) {
  const { t } = useTranslation('settings');
  const expanded = limit > PREVIEW_LIMIT;
  const more = () => (
    <Button
      variant="ghost"
      size="sm"
      aria-controls="telemetry-recent-list"
      onClick={() => onLimit(limit + PAGE_SIZE)}
    >
      {samples.length <= limit + PAGE_SIZE && !expanded
        ? t('telemetry.preview.showAll', { count: samples.length })
        : t('telemetry.preview.showMore', { count: Math.min(PAGE_SIZE, samples.length - limit) })}
    </Button>
  );
  return (
    <section className="settings-shortcut-group" aria-labelledby="telemetry-samples">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <h3 id="telemetry-samples" className="settings-section-title" aria-live="polite">
          {t('telemetry.preview.samples.title')}
          {samples.length > 0 && (
            <span className="ms-2 font-normal text-muted-foreground tabular-nums">
              {samples.length}
            </span>
          )}
        </h3>
        {samples.length > PREVIEW_LIMIT &&
          (expanded ? (
            <Button
              variant="ghost"
              size="sm"
              aria-controls="telemetry-recent-list"
              onClick={() => onLimit(PREVIEW_LIMIT)}
            >
              {t('telemetry.preview.showFewer')}
            </Button>
          ) : (
            more()
          ))}
      </div>
      <Card size="sm" className="settings-card">
        {samples.length === 0 ? (
          <SamplesEmpty status={status} />
        ) : (
          <ItemGroup id="telemetry-recent-list">
            {samples.slice(0, limit).map(({ sample, title, description, day }) => {
              const Icon = CHANNEL_ICONS[sample.kind];
              const id = sampleId(sample);
              return (
                <TelemetryRow
                  key={id}
                  icon={<Icon aria-hidden="true" />}
                  title={title}
                  description={description}
                  value={
                    <time dateTime={sample.day} title={sample.day}>
                      {day}
                    </time>
                  }
                  onOpen={() => onOpen(id)}
                />
              );
            })}
          </ItemGroup>
        )}
      </Card>
      {expanded && samples.length > limit && <div className="flex justify-center">{more()}</div>}
    </section>
  );
}
