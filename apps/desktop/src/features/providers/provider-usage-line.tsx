import { useTranslation } from 'react-i18next';
import { CircleAlert, RefreshCw } from 'lucide-react';
import { Badge } from '@atd/ui/components/badge';
import type { Connection } from '../../client/providers/schema';
import { IconButton } from '../../components/icon-button';
import {
  WINDOW_LABELS,
  WINDOW_SHORT_LABELS,
  balanceNumber,
  balanceText,
  percent,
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
 * The second line of a provider row: the plan badge and the connection's allowance. Its structure
 * comes from the connection's usage report, so it is drawn from the first frame (window labels
 * with "–") and only the numbers arrive with the read, into slots of fixed width. A trailing 20px
 * slot is always reserved for the retry or refresh button, so a failed or paused read never
 * widens the line; the slot sits outside the part that clips, so the button and its focus ring
 * stay whole. A connection without a report says so instead of drawing empty slots.
 */
export function ProviderUsageLine({
  connection,
  plan,
  enabled,
}: {
  connection: Connection;
  /** The plan badge's label, when the connection has a plan. */
  plan: string | null;
  /** Whether automatic usage reads may touch the keychain on this surface. */
  enabled: boolean;
}) {
  const { t, i18n } = useTranslation('providers');
  const report = connection.usageReport;
  const usage = useProviderUsage(connection, enabled && Boolean(report));
  const badge = plan ? (
    <Badge variant="secondary" className="provider-plan-badge">
      <span className="truncate">{plan}</span>
    </Badge>
  ) : null;
  if (!report)
    return (
      <div className="provider-usage-line">
        <div className="provider-usage-values">
          {badge}
          <span className="provider-usage-note">{t('connections.usage.none')}</span>
        </div>
      </div>
    );
  const { phase } = usage;
  const shown = shownUsage(report, phase === 'ok' ? usage.data : undefined);
  const reset = soonestReset(shownWindows(shown));
  const resetLabel = reset ? resetIn(reset.resetsAt, i18n.language) : null;
  const balance = shown.kind === 'balance' && shown.balance;
  const label = [
    ...(shown.kind === 'windows'
      ? shown.windows.map(({ id, window }) =>
          [t(WINDOW_LABELS[id]), window && percent(window.usedRatio)].filter(Boolean).join(' '),
        )
      : shown.kind === 'balance'
        ? [
            balance
              ? t('connections.usage.balanceWith', {
                  amount: balanceText(balance, i18n.language),
                })
              : t('connections.usage.balance'),
          ]
        : [t('connections.usage.none')]),
    resetLabel && t('connections.usage.resetsIn', { time: resetLabel }),
    phase === 'loading' && t('connections.usage.loading'),
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <div className="provider-usage-line">
      <div className="provider-usage-values">
        {badge}
        <div className="provider-usage-group">
          {/* The pairs abbreviate; assistive technology reads full names, values and the reset. */}
          <span className="sr-only">{label}</span>
          {shown.kind === 'windows' &&
            shown.windows.map(({ id, window }) => (
              <span key={id} className="provider-usage-pair" aria-hidden="true">
                <span>{t(WINDOW_SHORT_LABELS[id])}</span>
                <UsageValue
                  className="provider-usage-value"
                  number={window ? percentNumber(window.usedRatio) : null}
                  level={window ? windowLevel(window) : undefined}
                />
              </span>
            ))}
          {shown.kind === 'balance' && (
            <span className="provider-usage-pair" aria-hidden="true">
              <span>{t('connections.usage.balance')}</span>
              <UsageValue
                className="provider-usage-value"
                wide
                number={shown.balance ? balanceNumber(shown.balance, i18n.language) : null}
              />
            </span>
          )}
          {shown.kind === 'note' && (
            <span className="provider-usage-note" aria-hidden="true">
              {t('connections.usage.none')}
            </span>
          )}
        </div>
      </div>
      <span className="provider-usage-slot">
        {phase === 'error' && (
          <IconButton
            label={t('connections.usage.retryLimits')}
            size="icon-xs"
            className="provider-usage-action"
            data-tone="warning"
            onClick={() => void usage.refresh()}
          >
            <CircleAlert />
          </IconButton>
        )}
        {phase === 'paused' && (
          <IconButton
            label={t('connections.usage.pausedRefresh')}
            size="icon-xs"
            className="provider-usage-action"
            onClick={() => void usage.refresh()}
          >
            <RefreshCw />
          </IconButton>
        )}
      </span>
    </div>
  );
}
