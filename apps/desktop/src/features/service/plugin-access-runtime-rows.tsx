import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  PluginPermissionEntry,
  PluginPermissionsOverview,
  PluginResidentPermission,
  PluginRuntimeStatus,
  PluginSummary,
} from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import { Label } from '@atd/ui/components/label';
import { Skeleton } from '@atd/ui/components/skeleton';
import { Switch } from '@atd/ui/components/switch';
import { cn } from '@atd/ui/lib/utils';
import { LoadingPlaceholder, TextPlaceholder } from '../../components/loading-placeholder';
import { messageOf } from '../../lib/errors';
import { formatBytes } from '../addons/format-bytes';
import { relativeTime } from '../quick-panel/relative-time';
import { ExtensionLoadError } from './extension-detail-fields';
import './extension-overview.css';
import { confirmPluginAllow } from './plugin-consent-store';
import './plugin-page-flow.css';
import { usePluginConsentMutations } from './use-plugin-consents';
import {
  requestPluginTrust,
  usePluginRuntime,
  usePluginRuntimeMutations,
  type RuntimeAction,
} from './use-plugin-runtime';

type RuntimeView = PluginRuntimeStatus['state'] | 'changed';
type StatusTone = 'green' | 'amber' | 'blue' | 'red' | 'muted';

const MINUTE_MS = 60_000;

const RUNTIME_TONE: Record<RuntimeView, StatusTone> = {
  running: 'green',
  stopped: 'muted',
  starting: 'blue',
  stopping: 'blue',
  failed: 'red',
  changed: 'amber',
};

const TONE_CLASS: Record<StatusTone, string> = {
  green: 'text-status-green',
  amber: 'text-status-amber',
  blue: 'text-status-blue',
  red: 'text-destructive',
  muted: 'text-muted-foreground',
};

const isResident = (entry: PluginPermissionEntry): entry is PluginResidentPermission =>
  entry.kind === 'resident';

function useRuntimeDescription(
  status: PluginRuntimeStatus | null,
  name: string,
  enabled: boolean,
): string {
  const { t, i18n } = useTranslation('settings');
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!status || status.state !== 'running') return;
    const timer = setInterval(() => setNow(Date.now()), MINUTE_MS);
    return () => clearInterval(timer);
  }, [status]);
  if (!status) return '';
  const view: RuntimeView = status.trust === 'changed' ? 'changed' : status.state;
  switch (view) {
    case 'running': {
      const startedAt = status.startedAt ? Date.parse(status.startedAt) : Number.NaN;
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

/** Scheme A hairline runtime status, resident, and trust rows for `PluginAccessTab`. */
export function PluginAccessRuntimeRows({
  plugin,
  name,
  connected,
  locked,
  overview,
}: {
  plugin: PluginSummary;
  name: string;
  connected: boolean;
  locked: boolean;
  overview: PluginPermissionsOverview | null;
}) {
  const { t, i18n } = useTranslation('settings');
  const residentId = useId();
  const trustId = useId();
  const { status, failed, retry } = usePluginRuntime(plugin.id, connected);
  const mutations = usePluginRuntimeMutations(plugin.id);
  const consent = usePluginConsentMutations();
  const [residentBusy, setResidentBusy] = useState(false);
  const [trusting, setTrusting] = useState(false);
  const [trustNote, setTrustNote] = useState<string | null>(null);
  const description = useRuntimeDescription(status, name, plugin.enabled);

  if (!status) {
    if (!connected) return null;
    if (failed) {
      return (
        <div className="plugin-flow-row-stack">
          <ExtensionLoadError
            message={t('extensions.plugins.runtime.loadFailed')}
            onRetry={retry}
          />
        </div>
      );
    }
    return (
      <div className="plugin-flow-row">
        <LoadingPlaceholder label={t('extensions.detailLoading')} className="min-w-0 flex-1">
          <TextPlaceholder width="third" />
          <TextPlaceholder size="xs" width="twoThirds" className="mt-1" />
        </LoadingPlaceholder>
        <Skeleton className="h-6 w-16 shrink-0 rounded-xl" />
      </div>
    );
  }

  const view: RuntimeView = status.trust === 'changed' ? 'changed' : status.state;
  const tone = RUNTIME_TONE[view];
  const busy = !connected || locked || mutations.pending !== null;
  const percent = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 0 });
  const usage = view === 'running' ? status.usage : undefined;
  const warning = view === 'running' ? status.warning : undefined;
  const failure = view === 'failed' ? status.failure : undefined;
  const runtimeTitle =
    status.tier === 'sandboxed' && status.trust !== 'changed'
      ? t('extensions.plugins.runtime.sandboxedTitle')
      : t('extensions.plugins.runtime.trustedTitle');
  const residentEntry = overview?.groups.flatMap((group) => group.entries).find(isResident);
  const trustChanged = status.trust === 'changed';

  async function trust() {
    setTrusting(true);
    setTrustNote(null);
    try {
      setTrustNote(await requestPluginTrust(plugin.id, name, t));
    } catch (error) {
      setTrustNote(messageOf(error));
    } finally {
      setTrusting(false);
    }
  }

  async function setTrusted(next: boolean) {
    if (next) return trust();
    setTrustNote(null);
    try {
      await mutations.withdrawTrust();
    } catch {
      // Toast reports errors; switch keeps service state.
    }
  }

  async function setResident(next: boolean) {
    if (!overview) return;
    setResidentBusy(true);
    try {
      await (next
        ? confirmPluginAllow(overview, { resident: true })
        : consent.setResident({ id: plugin.id, granted: false }));
    } catch {
      // Toast reports errors; switch keeps service state.
    } finally {
      setResidentBusy(false);
    }
  }

  const actionButton = (kind: RuntimeAction, variant: 'outline' | 'ghost', label: string) => (
    <Button
      type="button"
      size="xs"
      variant={variant}
      disabled={busy}
      aria-busy={mutations.pending === kind || undefined}
      onClick={() => mutations.run(kind)}
    >
      {label}
    </Button>
  );

  return (
    <>
      <div className="plugin-flow-row">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="text-sm font-medium text-foreground">{runtimeTitle}</span>
            <span className={cn('inline-flex items-center gap-1.5 text-xs', TONE_CLASS[tone])}>
              <span className="extension-status-dot" data-tone={tone} aria-hidden />
              {t(`extensions.plugins.runtime.state.${view}`)}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
          {usage ? (
            <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
              <span>
                {t('extensions.plugins.runtime.memory')}{' '}
                <span className="text-foreground">
                  {t('extensions.plugins.runtime.memoryValue', {
                    used: formatBytes(usage.rssBytes, i18n.language),
                    limit: formatBytes(status.limits.rssBytes, i18n.language),
                  })}
                </span>
              </span>
              <span>
                {t('extensions.plugins.runtime.cpu')}{' '}
                <span className="text-foreground">
                  {t('extensions.plugins.runtime.cpuValue', {
                    percent: percent.format(usage.cpuPercent),
                  })}
                </span>
              </span>
            </p>
          ) : null}
          {warning ? (
            <p className="mt-1 text-xs text-status-amber">
              {t(`extensions.plugins.runtime.warning.${warning}`)}
            </p>
          ) : null}
        </div>
        {view === 'running' ? (
          <div className="flex shrink-0 items-center gap-1.5">
            {actionButton('restart', 'outline', t('extensions.plugins.runtime.restart'))}
            {actionButton('stop', 'ghost', t('extensions.plugins.runtime.stop'))}
          </div>
        ) : view === 'failed' ? (
          <div className="flex shrink-0 items-center gap-1.5">
            {actionButton('restart', 'outline', t('extensions.plugins.runtime.startAgain'))}
          </div>
        ) : view === 'changed' ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={!connected || locked || trusting}
            aria-busy={trusting || undefined}
            onClick={() => void trust()}
          >
            {t('extensions.plugins.runtime.trustAgain')}
          </Button>
        ) : null}
      </div>
      {failure ? (
        <div className="plugin-flow-row-stack plugin-tools-panel">
          <p className="font-mono text-xs break-all whitespace-pre-wrap text-muted-foreground">
            <span className="sr-only">{t('extensions.plugins.runtime.lastError')} </span>
            {failure.message}
          </p>
        </div>
      ) : null}
      {overview && residentEntry ? (
        <div className="plugin-flow-row">
          <div className="min-w-0 flex-1">
            <Label htmlFor={residentId} className="text-sm font-medium text-foreground">
              {t('extensions.plugins.runtime.resident.title')}
            </Label>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {t('extensions.plugins.runtime.resident.description')}
            </p>
          </div>
          <Switch
            id={residentId}
            checked={residentEntry.granted}
            disabled={!connected || residentBusy}
            aria-busy={residentBusy || undefined}
            onCheckedChange={(next) => void setResident(next)}
          />
        </div>
      ) : null}
      {status.trust === 'notEligible' ? null : (
        <div className="plugin-flow-row">
          <div className="min-w-0 flex-1">
            <Label htmlFor={trustId} className="text-sm font-medium text-foreground">
              {t('extensions.plugins.runtime.trust.title')}
            </Label>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {t(
                trustChanged
                  ? 'extensions.plugins.runtime.trust.changedDescription'
                  : 'extensions.plugins.runtime.trust.description',
              )}
            </p>
            {trustNote ? <p className="mt-1 text-xs text-status-amber">{trustNote}</p> : null}
          </div>
          <Switch
            id={trustId}
            checked={status.trust === 'trusted' || trustChanged}
            disabled={!connected || trusting || mutations.withdrawPending}
            aria-busy={trusting || mutations.withdrawPending || undefined}
            onCheckedChange={(next) => void setTrusted(next)}
          />
        </div>
      )}
    </>
  );
}
