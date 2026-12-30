import { CircleAlert, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { TelemetryStatusResponse } from '@atd/agent-contracts';
import { Badge } from '@atd/ui/components/badge';
import { Button } from '@atd/ui/components/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@atd/ui/components/dialog';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { Spinner } from '@atd/ui/components/spinner';

type BadgeTone = 'green' | 'blue' | 'amber' | 'gray';

function channelBadge(
  enabled: boolean,
  active: boolean,
  debugLocalOnly: boolean,
  hasDisabledReason: boolean,
  kind: 'usage' | 'crash',
): {
  tone: BadgeTone;
  key:
    | 'telemetry.preview.badges.usageActive'
    | 'telemetry.preview.badges.usageLocalDebug'
    | 'telemetry.preview.badges.usageSilenced'
    | 'telemetry.preview.badges.usageOff'
    | 'telemetry.preview.badges.crashActive'
    | 'telemetry.preview.badges.crashLocalDebug'
    | 'telemetry.preview.badges.crashSilenced'
    | 'telemetry.preview.badges.crashOff';
} {
  if (kind === 'usage') {
    if (debugLocalOnly && enabled) {
      return { tone: 'blue', key: 'telemetry.preview.badges.usageLocalDebug' };
    }
    if (active) return { tone: 'green', key: 'telemetry.preview.badges.usageActive' };
    if (enabled && hasDisabledReason) {
      return { tone: 'amber', key: 'telemetry.preview.badges.usageSilenced' };
    }
    return { tone: 'gray', key: 'telemetry.preview.badges.usageOff' };
  }
  if (debugLocalOnly && enabled) {
    return { tone: 'blue', key: 'telemetry.preview.badges.crashLocalDebug' };
  }
  if (active) return { tone: 'green', key: 'telemetry.preview.badges.crashActive' };
  if (enabled && hasDisabledReason) {
    return { tone: 'amber', key: 'telemetry.preview.badges.crashSilenced' };
  }
  return { tone: 'gray', key: 'telemetry.preview.badges.crashOff' };
}

/**
 * Inspects allowlisted telemetry fields and real local JSON payload samples from
 * `GET /v1/telemetry/status`. Every scrollable region goes through `ScrollArea`.
 */
export function TelemetryPreviewDialog({
  open,
  onOpenChange,
  status,
  loading,
  error,
  onRefresh,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  status: TelemetryStatusResponse | null;
  loading: boolean;
  error: boolean;
  onRefresh: () => void;
}) {
  const { t } = useTranslation('settings');
  const { t: tCommon } = useTranslation('common');

  const samples = status?.recentSamples ?? [];
  const allowedFields = status?.allowedFields ?? [];
  const samplesJson = samples.length > 0 ? JSON.stringify(samples, null, 2) : null;
  const hasDisabledReason = status?.effectiveDisabledReason !== null;
  const usageBadge = status
    ? channelBadge(
        status.usageEnabled,
        status.effectiveUsageActive,
        status.debugLocalOnly,
        hasDisabledReason,
        'usage',
      )
    : null;
  const crashBadge = status
    ? channelBadge(
        status.crashEnabled,
        status.effectiveCrashActive,
        status.debugLocalOnly,
        hasDisabledReason,
        'crash',
      )
    : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-w-2xl flex-col gap-4">
        <DialogHeader>
          <DialogTitle>{t('telemetry.preview.title')}</DialogTitle>
          <DialogDescription className="whitespace-normal">
            {t('telemetry.preview.description')}
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden">
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              {usageBadge && (
                <Badge variant="status" tone={usageBadge.tone}>
                  {t(usageBadge.key)}
                </Badge>
              )}
              {crashBadge && (
                <Badge variant="status" tone={crashBadge.tone}>
                  {t(crashBadge.key)}
                </Badge>
              )}
              {status?.endpointHost && (
                <Badge variant="outline">
                  {t('telemetry.preview.badges.endpoint', { host: status.endpointHost })}
                </Badge>
              )}
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loading || !window.desktop?.telemetry}
              aria-busy={loading || undefined}
              onClick={onRefresh}
            >
              {loading ? (
                <Spinner data-icon="inline-start" aria-hidden="true" />
              ) : (
                <RefreshCw data-icon="inline-start" aria-hidden="true" />
              )}
              {t('telemetry.preview.refresh')}
            </Button>
          </div>

          {error && (
            <p className="settings-inline-error shrink-0" role="alert">
              <CircleAlert aria-hidden="true" />
              <span>{t('telemetry.preview.loadFailed')}</span>
            </p>
          )}

          <div className="flex shrink-0 flex-col gap-1.5">
            <h4 className="text-xs font-medium text-muted-foreground">
              {t('telemetry.preview.allowedFieldsTitle')}
            </h4>
            {allowedFields.length > 0 ? (
              <ScrollArea className="max-h-24 rounded-xl bg-muted/50" scrollShadow>
                <div className="flex flex-wrap gap-1.5 p-2.5">
                  {allowedFields.map((field) => (
                    <Badge key={field} variant="secondary" className="font-mono">
                      {field}
                    </Badge>
                  ))}
                </div>
              </ScrollArea>
            ) : (
              <p className="rounded-xl bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
                {t('telemetry.preview.allowedFieldsFallback')}
              </p>
            )}
          </div>

          <div className="flex min-h-0 flex-1 flex-col gap-1.5">
            <h4 className="shrink-0 text-xs font-medium text-muted-foreground">
              {t('telemetry.preview.samplesTitle', { count: samples.length })}
            </h4>
            <ScrollArea
              orientation="both"
              gutter="auto"
              scrollShadow
              className="h-64 max-h-full min-h-32 rounded-xl bg-muted/50"
            >
              {loading && !status ? (
                <p className="p-3 text-xs text-muted-foreground">
                  {t('telemetry.preview.loading')}
                </p>
              ) : samplesJson ? (
                <pre className="p-3 font-mono text-xs whitespace-pre text-foreground">
                  {samplesJson}
                </pre>
              ) : (
                <p className="p-3 text-xs text-muted-foreground">
                  {t('telemetry.preview.samplesEmpty')}
                </p>
              )}
            </ScrollArea>
          </div>
        </div>

        <DialogFooter className="shrink-0">
          <DialogClose asChild>
            <Button type="button" variant="outline">
              {tCommon('close')}
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
