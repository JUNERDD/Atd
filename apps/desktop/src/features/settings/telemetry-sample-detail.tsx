import { useTranslation } from 'react-i18next';
import type { TelemetryRecord, TelemetrySubmission } from '@atd/agent-contracts';
import { Card } from '@atd/ui/components/card';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@atd/ui/components/tabs';
import { CodeBlock } from '../agent/transcript/code-block';
import { SettingsHeading } from './settings-heading';
import { TelemetryFacts } from './telemetry-facts';
import { metricBuckets, metricNote, metricTitle, sampleDescription } from './telemetry-sample-copy';

export function TelemetrySampleDetail({ sample }: { sample: TelemetryRecord }) {
  const { t, i18n } = useTranslation('settings');
  const { kind, metric, counts } = sample;
  const title = metricTitle(metric, t);
  const note = metricNote(metric, t);
  // Only the service queue has the real code. Keep the field visible in copied previews.
  const preview = {
    schemaVersion: 3,
    kind,
    metric,
    counts,
    reportId: t('telemetry.preview.hiddenReportId'),
  } satisfies TelemetrySubmission;
  const recorded = metricBuckets(metric, t).filter(({ bucket }) => counts[bucket] !== undefined);
  return (
    <>
      <div className="telemetry-heading">
        <SettingsHeading
          subpage
          title={title}
          description={sampleDescription(sample, i18n.language, t)}
          backLabel={t('telemetry.preview.backToSamples')}
        />
      </div>
      <Tabs defaultValue="summary" className="mt-4 min-w-0 gap-4">
        <TabsList aria-label={t('telemetry.preview.sampleView')}>
          <TabsTrigger value="summary" className="px-3">
            {t('telemetry.preview.summary')}
          </TabsTrigger>
          <TabsTrigger value="json" className="px-3">
            {t('telemetry.preview.raw')}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="summary" className="flex flex-col gap-3">
          {note && <p className="text-sm text-muted-foreground">{note}</p>}
          <TelemetryFacts
            title={t('telemetry.preview.fieldLabels.counts')}
            values={recorded.map(({ label, bucket }) => [label, counts[bucket]])}
          />
        </TabsContent>
        <TabsContent value="json" className="min-w-0">
          <Card size="sm" className="settings-card">
            <ScrollArea orientation="both" className="telemetry-code" scrollShadow>
              <CodeBlock contents={JSON.stringify(preview, null, 2)} language="json" flush />
            </ScrollArea>
          </Card>
        </TabsContent>
      </Tabs>
    </>
  );
}
