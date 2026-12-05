import { useTranslation } from 'react-i18next';
import { CircleAlert } from 'lucide-react';
import { Button } from '@atd/ui/components/button';
import { Progress } from '@atd/ui/components/progress';
import type { Connection } from '../../client/providers/schema';
import {
  WINDOW_SHORT_LABELS,
  balanceNumber,
  percentNumber,
  resetIn,
  shownUsage,
  shownWindows,
  soonestReset,
  windowLevel,
} from './provider-usage-format';
import { UsageValue } from './provider-usage-value';
import { useProviderUsage } from './use-provider-usage';

/**
 * The allowance at the top of the model popover's root view. It exists only for a connection that
 * reports usage and can be read, and keeps one height in every phase: the header, the window
 * columns with their labels and empty bars, or the balance, are there from the first frame, and
 * the read only fills in numbers, the bars and the soonest reset. The header's right side offers
 * the manual refresh when the read failed or automatic reads are paused.
 */
export function ProviderUsageStrip({
  connection,
  enabled,
}: {
  connection: Connection;
  /** Whether automatic usage reads may touch the keychain on this surface. */
  enabled: boolean;
}) {
  const { t, i18n } = useTranslation('providers');
  const report = connection.usageReport;
  const usage = useProviderUsage(connection, enabled && Boolean(report));
  const { phase } = usage;
  if (!report || phase === 'none' || phase === 'blocked') return null;
  const shown = shownUsage(report, phase === 'ok' ? usage.data : undefined);
  const reset = soonestReset(shownWindows(shown));
  const resetLabel = reset ? resetIn(reset.resetsAt, i18n.language) : null;
  const title = t(
    report.kind === 'balance'
      ? 'connections.usage.stripTitleBalance'
      : 'connections.usage.stripTitle',
    { name: connection.name },
  );
  return (
    <section className="provider-usage-strip" aria-label={title}>
      <div className="provider-usage-strip-header">
        <span className="provider-usage-strip-title">{title}</span>
        {phase === 'ok' && resetLabel && (
          <span className="provider-usage-strip-reset">
            {t('connections.usage.resetsIn', { time: resetLabel })}
          </span>
        )}
        {phase === 'error' && (
          <Button
            variant="link"
            size="xs"
            className="provider-usage-link"
            data-tone="warning"
            onClick={() => void usage.refresh()}
          >
            <CircleAlert aria-hidden />
            {t('connections.usage.retryShort')}
          </Button>
        )}
        {phase === 'paused' && (
          <Button
            variant="link"
            size="xs"
            className="provider-usage-link"
            onClick={() => void usage.refresh()}
          >
            {t('connections.usage.pausedShort')}
          </Button>
        )}
      </div>
      <div className="provider-usage-strip-body">
        {shown.kind === 'windows' &&
          shown.windows.map(({ id, window }) => (
            <div key={id} className="provider-usage-cell">
              <div className="provider-usage-cell-top">
                <span className="provider-usage-cell-label">{t(WINDOW_SHORT_LABELS[id])}</span>
                <UsageValue
                  className="provider-usage-strip-value"
                  number={window ? percentNumber(window.usedRatio) : null}
                  level={window ? windowLevel(window) : undefined}
                />
              </div>
              <Progress
                aria-hidden
                className="provider-usage-bar"
                data-level={window ? windowLevel(window) : undefined}
                value={window ? window.usedRatio * 100 : 0}
              />
            </div>
          ))}
        {shown.kind === 'balance' && (
          <div className="provider-usage-cell">
            <div className="provider-usage-cell-top">
              <span className="provider-usage-cell-label">{t('connections.usage.balance')}</span>
              <UsageValue
                className="provider-usage-strip-value"
                wide
                number={shown.balance ? balanceNumber(shown.balance, i18n.language) : null}
              />
            </div>
          </div>
        )}
        {shown.kind === 'note' && (
          <p className="provider-usage-strip-note">{t('connections.usage.none')}</p>
        )}
      </div>
    </section>
  );
}
