import type { ReactNode } from 'react';
import {
  AppWindow,
  CircleCheck,
  CircleDashed,
  CircleOff,
  Globe,
  Lock,
  Monitor,
  ShieldAlert,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { CapabilityProfile, ComputerStatusResponse } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import { Card } from '@atd/ui/components/card';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@atd/ui/components/collapsible';
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from '@atd/ui/components/item';
import { Spinner } from '@atd/ui/components/spinner';
import type { ComputerShellState } from '../../client/computer-contract';
import type { SettingsSnapshot } from '../../client/settings-contract';
import { showErrorToast } from '../../components/toast-store';
import { SettingsDisclosure } from '../settings/settings-disclosure';
import { useCaptureConsent, type CaptureConsentView } from './use-capture-consent';

type HostState = ComputerShellState['host'];

const HOST_ICONS: Record<HostState, ReactNode> = {
  ready: <CircleCheck className="text-status-green" />,
  starting: <CircleDashed />,
  locked: <Lock />,
  unavailable: <CircleOff />,
};

/** Keep each icon with its label when a trailing action wraps onto its own line. */
export function StatusRow({
  icon,
  title,
  description,
  detail,
  action,
  anchor,
  children,
}: {
  icon: ReactNode;
  title: string;
  description?: string | undefined;
  detail?: string | undefined;
  action?: ReactNode;
  anchor?: string;
  children?: ReactNode;
}) {
  return (
    <Item asChild size="sm" className="settings-card-row">
      <li data-settings-anchor={anchor}>
        <div className="flex min-w-[min(120px,100%)] flex-1 items-center gap-3.5">
          <ItemMedia variant="icon">{icon}</ItemMedia>
          <ItemContent className="wrap-anywhere">
            <ItemTitle className="whitespace-normal">{title}</ItemTitle>
            {description && (
              <ItemDescription className="whitespace-normal">{description}</ItemDescription>
            )}
            {detail ? (
              <ItemDescription className="text-xs wrap-anywhere whitespace-normal" title={detail}>
                {detail}
              </ItemDescription>
            ) : null}
          </ItemContent>
        </div>
        {action && <ItemActions className="ml-auto max-w-full">{action}</ItemActions>}
        {children}
      </li>
    </Item>
  );
}

/** Only show a second line while macOS is asking or when there is a result to report. */
function CaptureConsentRow({ shell }: { shell: ComputerShellState }) {
  const { t, i18n } = useTranslation('settings');
  const { view, prepare, available } = useCaptureConsent(shell);
  const description = (view: CaptureConsentView) => {
    switch (view.phase) {
      case 'notPrepared':
        return t('computer.capture.notPrepared');
      case 'preparing':
        return t('computer.capture.preparing');
      case 'prepared': {
        const time = new Intl.DateTimeFormat(i18n.language, {
          dateStyle: 'medium',
          timeStyle: 'short',
        }).format(new Date(view.primedAt));
        return t('computer.capture.prepared', { time });
      }
      case 'failed':
        return t(`computer.capture.${view.reason}`);
    }
  };
  const preparing = view.phase === 'preparing';
  return (
    <StatusRow
      anchor="computer-capture"
      icon={<Monitor />}
      title={t('computer.capture.title')}
      description={view.phase === 'notPrepared' ? undefined : description(view)}
      action={
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!available}
          aria-description={view.phase === 'notPrepared' ? description(view) : undefined}
          title={view.phase === 'notPrepared' ? description(view) : undefined}
          aria-busy={preparing || undefined}
          aria-disabled={preparing || undefined}
          onClick={() => void prepare()}
        >
          {preparing && <Spinner data-icon="inline-start" />}
          {t(view.phase === 'prepared' ? 'computer.capture.again' : 'computer.capture.start')}
        </Button>
      }
    />
  );
}

/** Keep permissions and engine failures visible even with the runtime details collapsed. */
export function ComputerStatusCard({
  shell,
  status,
  snapshot,
}: {
  shell: ComputerShellState | null;
  status: ComputerStatusResponse | null;
  snapshot: SettingsSnapshot | null;
}) {
  const { t } = useTranslation('settings');
  const settings = window.desktop?.settings;
  const host: HostState = shell?.host ?? status?.host.state ?? 'unavailable';
  const engines = (shell?.engines ?? []).filter((engine) => engine.state !== 'notInstalled');
  const profiles = new Map(
    (status?.host.profiles ?? []).map((profile) => [profile.engine, profile]),
  );
  // Every engine works in the background; the profile says whether its host can also fall back to
  // the foreground for a task. The note says how it delivers and how it was checked.
  const capability = (profile: CapabilityProfile | undefined, unqualified: boolean) => {
    if (!profile) return undefined;
    const delivery = t(
      profile.delivery.includes('foreground')
        ? 'computer.capability.backgroundAndForeground'
        : 'computer.capability.background',
    );
    if (unqualified) return delivery;
    return `${delivery} · ${t(`computer.capability.${profile.qualification}`)}`;
  };
  const permission = (
    key: 'accessibility' | 'screenRecording',
    missing: boolean,
    request: (() => Promise<void>) | undefined,
  ) =>
    missing && (
      <StatusRow
        icon={<ShieldAlert />}
        title={t(`computer.permission.${key}.title`)}
        description={t(`computer.permission.${key}.description`)}
        action={
          request && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void request().catch(showErrorToast)}
            >
              {t('computer.permission.open')}
            </Button>
          )
        }
      />
    );
  return (
    <Collapsible>
      <Card size="sm" className="settings-card">
        <ItemGroup aria-label={t('computer.statusLabel')}>
          <StatusRow
            anchor="computer-status"
            icon={HOST_ICONS[host]}
            title={t(`computer.host.${host}.title`)}
            description={host === 'ready' ? undefined : t(`computer.host.${host}.description`)}
            action={
              engines.length > 0 && (
                <CollapsibleTrigger asChild>
                  <SettingsDisclosure className="min-h-7 text-sm">
                    {t('computer.details')}
                  </SettingsDisclosure>
                </CollapsibleTrigger>
              )
            }
          >
            {engines.length > 0 && (
              <CollapsibleContent className="basis-full">
                <div className="flex flex-col gap-3 border-t pt-3 text-sm wrap-anywhere">
                  {host === 'ready' && (
                    <p className="text-muted-foreground">{t('computer.host.ready.description')}</p>
                  )}
                  <dl className="flex flex-col gap-3">
                    {engines.map((engine) => {
                      const profile = profiles.get(engine.engine);
                      const note = capability(profile, engine.state === 'unqualified');
                      return (
                        <div
                          key={engine.engine}
                          className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1"
                        >
                          <dt className="font-medium">{t(`computer.engine.${engine.engine}`)}</dt>
                          {profile?.engineVersion && (
                            <dd className="text-xs text-muted-foreground tabular-nums">
                              {t('computer.engineVersion', { version: profile.engineVersion })}
                            </dd>
                          )}
                          <dd className="basis-full text-muted-foreground">
                            {[t(`computer.engineState.${engine.state}`), note]
                              .filter(Boolean)
                              .join(' · ')}
                          </dd>
                        </div>
                      );
                    })}
                  </dl>
                </div>
              </CollapsibleContent>
            )}
          </StatusRow>
          {engines
            .filter(
              (engine) =>
                engine.state === 'unavailable' || engine.state === 'starting' || engine.detail,
            )
            .map((engine) => (
              <StatusRow
                key={engine.engine}
                icon={engine.engine === 'playwright' ? <Globe /> : <AppWindow />}
                title={t(`computer.engine.${engine.engine}`)}
                description={t(`computer.engineState.${engine.state}`)}
                detail={engine.detail || undefined}
              />
            ))}
          {permission(
            'accessibility',
            snapshot?.accessibilityTrusted === false || shell?.postEventAccess === false,
            settings?.requestAccessibility,
          )}
          {permission(
            'screenRecording',
            snapshot?.screenRecordingTrusted === false,
            settings?.requestScreenRecording,
          )}
          {shell && <CaptureConsentRow shell={shell} />}
        </ItemGroup>
      </Card>
    </Collapsible>
  );
}
