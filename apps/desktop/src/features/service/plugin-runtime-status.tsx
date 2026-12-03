import { useEffect, useState, type ReactNode } from 'react';
import {
  CircleAlert,
  CircleDot,
  CirclePause,
  Loader,
  RotateCw,
  ShieldAlert,
  ShieldCheck,
  Square,
  type LucideIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PluginRuntimeStatus } from '@atd/agent-contracts';
import { Badge } from '@atd/ui/components/badge';
import { Button } from '@atd/ui/components/button';
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemTitle,
} from '@atd/ui/components/item';
import { cn } from '@atd/ui/lib/utils';
import { formatBytes } from '../addons/format-bytes';
import { relativeTime } from '../quick-panel/relative-time';
import type { RuntimeAction } from './use-plugin-runtime';

/**
 * What the status row shows: the runtime's state, except that code changed since the user
 * trusted it stops it until they trust it again or withdraw trust (`trust: 'changed'`).
 */
type RuntimeView = PluginRuntimeStatus['state'] | 'changed';

const SPINNING = 'animate-spin text-muted-foreground motion-reduce:animate-none';
const ICONS: Record<RuntimeView, { icon: LucideIcon; className: string }> = {
  running: { icon: CircleDot, className: 'text-status-green' },
  stopped: { icon: CirclePause, className: 'text-muted-foreground' },
  starting: { icon: Loader, className: SPINNING },
  stopping: { icon: Loader, className: SPINNING },
  failed: { icon: CircleAlert, className: 'text-destructive' },
  changed: { icon: ShieldAlert, className: 'text-status-amber' },
};

function viewOf(status: PluginRuntimeStatus): RuntimeView {
  return status.trust === 'changed' ? 'changed' : status.state;
}

/** Sandboxed (outline) or Trusted (amber: it runs with the user's own access). */
function TierBadge({ status }: { status: PluginRuntimeStatus }) {
  const { t } = useTranslation('settings');
  if (status.tier === 'sandboxed' && status.trust !== 'changed')
    return <Badge variant="outline">{t('extensions.plugins.runtime.tier.sandboxed')}</Badge>;
  const Icon = status.trust === 'changed' ? ShieldAlert : ShieldCheck;
  return (
    <Badge variant="status" tone="amber">
      <Icon data-icon="inline-start" />
      {t('extensions.plugins.runtime.tier.trusted')}
    </Badge>
  );
}

/** One "label value" pair of the metrics line. */
function Metric({ label, value }: { label: string; value: string }) {
  return (
    <span className="flex gap-1.5">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-foreground">{value}</span>
    </span>
  );
}

const MINUTE_MS = 60_000;

/** The current time, read again every minute, for "Started 12 min ago" to keep counting. */
function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), MINUTE_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/**
 * What the state means for the user, in a sentence or two. The tier badge says where it runs and
 * the background switch below says whether it stays running, so the description repeats neither:
 * a running runtime says only when it started and, unless it stays running, when it stops.
 */
function useDescription(status: PluginRuntimeStatus, name: string, enabled: boolean): string {
  const { t, i18n } = useTranslation('settings');
  const now = useMinuteClock();
  switch (viewOf(status)) {
    case 'running': {
      const startedAt = status.startedAt ? Date.parse(status.startedAt) : Number.NaN;
      // A runtime that started in the last minute, or within the clock's last tick, just started.
      const time =
        Number.isNaN(startedAt) || now - startedAt < MINUTE_MS
          ? t('extensions.plugins.runtime.detail.justNow')
          : relativeTime(startedAt, i18n.language, now);
      const started = t('extensions.plugins.runtime.detail.started', { time });
      return status.resident
        ? started
        : `${started} ${t('extensions.plugins.runtime.detail.idleStop')}`;
    }
    case 'stopped':
      return enabled
        ? t('extensions.plugins.runtime.detail.stopped')
        : t('extensions.plugins.runtime.detail.stoppedOff', { name });
    case 'starting':
      return t('extensions.plugins.runtime.detail.starting');
    case 'stopping':
      return t('extensions.plugins.runtime.detail.stopping');
    case 'failed':
      return t('extensions.plugins.runtime.detail.failed');
    case 'changed':
      return t('extensions.plugins.runtime.detail.changed');
  }
}

/**
 * The runtime block's status row (App / Plugin runtime block · Rhea, Status row): the state's icon
 * and title with the tier, what it means, memory and CPU while it runs (with the limit it is
 * stopped at), why it last stopped against its will, and the state's actions. The last error runs
 * the row's full width under them, so the actions center on the title and description alone and a
 * long stack trace is not squeezed beside them. The icon leads the title line rather than a column
 * of its own, so the row's text starts at the same edge as the switch rows under it; it is not an
 * `ItemMedia`, which the plugin page rings like a plugin's icon.
 */
export function PluginRuntimeStatusRow({
  status,
  name,
  enabled,
  locked,
  pending,
  trusting,
  onAction,
  onTrust,
}: {
  status: PluginRuntimeStatus;
  name: string;
  /** The plugin is on; a plugin that is off never starts its runtime. */
  enabled: boolean;
  locked: boolean;
  pending: RuntimeAction | null;
  /** The native trust dialog is showing. */
  trusting: boolean;
  onAction: (action: RuntimeAction) => void;
  onTrust: () => void;
}) {
  const { t, i18n } = useTranslation('settings');
  const view = viewOf(status);
  const { icon: Icon, className } = ICONS[view];
  const description = useDescription(status, name, enabled);
  const busy = locked || pending !== null;
  const action = (kind: RuntimeAction, icon: ReactNode, label: string) => (
    <Button
      type="button"
      size="sm"
      variant="outline"
      disabled={busy}
      aria-busy={pending === kind || undefined}
      onClick={() => onAction(kind)}
    >
      {icon}
      {label}
    </Button>
  );
  const percent = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 0 });
  const usage = view === 'running' ? status.usage : undefined;
  const warning = view === 'running' ? status.warning : undefined;
  // A failure outlives later starts until a restart; only the failed state is about it.
  const failure = view === 'failed' ? status.failure : undefined;
  return (
    <Item asChild size="sm" className="settings-card-row gap-y-2.5">
      <li>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3.5 gap-y-2.5">
          <ItemContent className="min-w-40 gap-0.5">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="flex min-w-0 items-center gap-1.5">
                <Icon aria-hidden="true" className={cn('size-4 shrink-0', className)} />
                <ItemTitle className="whitespace-normal">
                  {t(`extensions.plugins.runtime.state.${view}`)}
                </ItemTitle>
              </span>
              <TierBadge status={status} />
            </div>
            <ItemDescription className="text-pretty whitespace-normal">
              {description}
            </ItemDescription>
            {usage ? (
              <p className="flex flex-wrap gap-x-4 gap-y-0.5 pt-1 text-xs">
                <Metric
                  label={t('extensions.plugins.runtime.memory')}
                  value={t('extensions.plugins.runtime.memoryValue', {
                    used: formatBytes(usage.rssBytes, i18n.language),
                    limit: formatBytes(status.limits.rssBytes, i18n.language),
                  })}
                />
                <Metric
                  label={t('extensions.plugins.runtime.cpu')}
                  value={t('extensions.plugins.runtime.cpuValue', {
                    percent: percent.format(usage.cpuPercent),
                  })}
                />
              </p>
            ) : null}
            {warning ? (
              <p className="pt-1 text-xs text-status-amber">
                {t(`extensions.plugins.runtime.warning.${warning}`)}
              </p>
            ) : null}
          </ItemContent>
          {view === 'running' ? (
            <ItemActions className="flex-wrap gap-1.5">
              {action(
                'restart',
                <RotateCw data-icon="inline-start" />,
                t('extensions.plugins.runtime.restart'),
              )}
              {action(
                'stop',
                <Square data-icon="inline-start" />,
                t('extensions.plugins.runtime.stop'),
              )}
            </ItemActions>
          ) : view === 'failed' ? (
            <ItemActions>
              {action(
                'restart',
                <RotateCw data-icon="inline-start" />,
                t('extensions.plugins.runtime.startAgain'),
              )}
            </ItemActions>
          ) : view === 'changed' ? (
            <ItemActions>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={locked || trusting}
                aria-busy={trusting || undefined}
                onClick={onTrust}
              >
                <ShieldCheck data-icon="inline-start" />
                {t('extensions.plugins.runtime.trustAgain')}
              </Button>
            </ItemActions>
          ) : null}
        </div>
        {failure ? (
          <ItemFooter>
            <p className="min-w-0 flex-1 rounded-xl bg-muted px-2.5 py-2 font-mono text-xs break-all whitespace-pre-wrap text-muted-foreground">
              <span className="sr-only">{t('extensions.plugins.runtime.lastError')} </span>
              {failure.message}
            </p>
          </ItemFooter>
        ) : null}
      </li>
    </Item>
  );
}
