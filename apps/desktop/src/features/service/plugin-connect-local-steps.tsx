import { useEffect, useState } from 'react';
import { Check, Copy, ExternalLink, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import { showErrorToast } from '../../components/toast-store';
import type { PrerequisiteCheckItem } from './plugin-connect-ops';
import {
  ConnectLoadingStep,
  FlowActionRow,
  StepInlineError,
  type ConnectController,
} from './plugin-connect-steps';
import { PluginInstallPreviewView } from './plugin-install-preview';
import './extension-overview.css';

function openGuideLink(url: string) {
  const open = window.desktop?.agent?.openLink(url);
  if (open) void open.catch((error: unknown) => showErrorToast(error));
}

function InstallGuideButton({ url, label }: { url: string; label: string }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      className="text-muted-foreground hover:text-foreground"
      onClick={() => openGuideLink(url)}
    >
      {label}
      <ExternalLink data-icon="inline-end" aria-hidden="true" />
    </Button>
  );
}

function MissingPrerequisiteRow({
  item,
  showGuide,
}: {
  item: PrerequisiteCheckItem;
  showGuide: boolean;
}) {
  const { t } = useTranslation('plugins');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1_800);
    return () => window.clearTimeout(timer);
  }, [copied]);

  function copyCommand(command: string) {
    const write = window.desktop?.agent
      ? window.desktop.agent.copy(command)
      : navigator.clipboard.writeText(command);
    void write.then(
      () => setCopied(true),
      (error: unknown) => showErrorToast(error),
    );
  }

  const label = item.label || item.command;
  const { installCommand, installUrl } = item;
  return (
    <div className="plugin-flow-row-stack">
      <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="extension-status-dot" data-tone="amber" aria-hidden="true" />
          <span className="font-medium text-foreground">{label}</span>
          {item.label && item.label !== item.command ? (
            <span className="font-mono text-muted-foreground">{item.command}</span>
          ) : null}
          {showGuide && installUrl ? (
            <InstallGuideButton url={installUrl} label={t('connect.local.installGuide')} />
          ) : null}
        </div>
        <span className="shrink-0 text-status-amber">{t('connect.local.statusMissing')}</span>
      </div>
      {installCommand ? (
        <div className="plugin-cmd-bar">
          <span className="font-mono text-xs text-muted-foreground select-none" aria-hidden="true">
            $
          </span>
          <code className="plugin-cmd-code font-mono">{installCommand}</code>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="shrink-0"
            onClick={() => copyCommand(installCommand)}
          >
            {copied ? (
              <Check data-icon="inline-start" aria-hidden="true" />
            ) : (
              <Copy data-icon="inline-start" aria-hidden="true" />
            )}
            {copied ? t('connect.local.copiedCommand') : t('connect.local.copyCommand')}
          </Button>
        </div>
      ) : null}
      {item.authHint ? <p className="text-xs text-muted-foreground">{item.authHint}</p> : null}
    </div>
  );
}

/** Flat prerequisite checklist shown inside `.plugin-flow-group` when local binaries are missing. */
export function LocalMissingStep({
  c,
  disabled = false,
}: {
  c: ConnectController;
  disabled?: boolean;
}) {
  const { t } = useTranslation('plugins');
  const missingUrls = [
    ...new Set(
      c.prereqs.flatMap((item) => (!item.ready && item.installUrl ? [item.installUrl] : [])),
    ),
  ];
  const sharedInstallUrl = missingUrls.length === 1 ? missingUrls[0] : null;
  const showPerItemGuide = missingUrls.length > 1;
  return (
    <>
      <FlowActionRow
        title={t('connect.local.missingTitle')}
        description={t('connect.local.missingDescription', { name: c.title })}
        leadingAction={
          sharedInstallUrl ? (
            <InstallGuideButton url={sharedInstallUrl} label={t('connect.local.installGuide')} />
          ) : null
        }
        primary={{
          label: t('connect.local.checkAgain'),
          busy: c.busy,
          disabled,
          icon: <RefreshCw data-icon="inline-start" aria-hidden="true" />,
          onClick: () => void c.handleRecheckPrereqs(),
        }}
      />
      {c.prereqs.map((item) => {
        if (!item.ready) {
          return (
            <MissingPrerequisiteRow key={item.command} item={item} showGuide={showPerItemGuide} />
          );
        }
        const label = item.label || item.command;
        return (
          <div key={item.command} className="plugin-flow-row">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-xs">
              <span className="extension-status-dot" data-tone="green" aria-hidden="true" />
              <span className="text-foreground">{label}</span>
              {item.label && item.label !== item.command ? (
                <span className="font-mono text-muted-foreground">{item.command}</span>
              ) : null}
            </div>
            <span className="shrink-0 text-xs text-muted-foreground">
              {item.via === 'bundled'
                ? t('connect.local.statusBundled')
                : t('connect.local.statusReady')}
            </span>
          </div>
        );
      })}
    </>
  );
}

interface LocalStepProps {
  c: ConnectController;
  canApprove: boolean;
  disabled?: boolean;
  onCancel?: () => void;
}

/** Flat approval row shown inside `.plugin-flow-group` when local prerequisites are satisfied. */
export function LocalReadyStep({ c, canApprove, disabled = false, onCancel }: LocalStepProps) {
  const { t } = useTranslation('plugins');
  const needsMcpApproval = (c.preview?.review.stdio.length ?? 0) > 0 || Boolean(c.serverId);
  const notes = [
    ...c.prereqs.flatMap((item) => (item.authHint ? [item.authHint] : [])),
    ...(needsMcpApproval && !canApprove ? [t('connect.local.noHostNote')] : []),
  ];
  const label = !needsMcpApproval
    ? c.busy
      ? t('connect.instant.adding')
      : t('connect.local.add')
    : c.busy
      ? t('connect.local.allowing')
      : c.installed
        ? t('connect.local.reviewAndAllow')
        : t('connect.local.addAndAllow');
  return (
    <FlowActionRow
      title={
        <span className="flex items-center gap-2">
          <span className="extension-status-dot" data-tone="green" aria-hidden="true" />
          <span>
            {c.usesBundledRuntime ? t('connect.local.bundledTitle') : t('connect.local.readyTitle')}
          </span>
        </span>
      }
      description={
        <>
          {c.usesBundledRuntime ? <p>{t('connect.local.bundledDescription')}</p> : null}
          <p>
            {t(
              needsMcpApproval
                ? 'connect.local.readyDescription'
                : 'connect.local.readyCliDescription',
              { name: c.title },
            )}
          </p>
        </>
      }
      note={
        notes.length > 0
          ? notes.map((line) => (
              <p key={line} className="mt-0.5 first:mt-0">
                {line}
              </p>
            ))
          : undefined
      }
      disabled={disabled}
      error={c.inlineError}
      secondary={
        onCancel ? { label: t('connect.cancel'), disabled: c.busy, onClick: onCancel } : undefined
      }
      primary={{
        label,
        busy: c.busy,
        disabled: needsMcpApproval && !canApprove,
        onClick: () => void c.handleLocalAllow(),
      }}
    />
  );
}

/** Shown when native macOS LaunchApprovals confirmation was declined or interrupted (`localDenied`). */
export function LocalDeniedStep({ c, canApprove, disabled = false, onCancel }: LocalStepProps) {
  const { t } = useTranslation('plugins');
  const reason = c.deniedReason;
  const detail =
    reason === 'busy' || reason === 'changed' || reason === 'unavailable'
      ? t(`connect.local.deniedReasons.${reason}`)
      : c.addedInSession
        ? t('connect.local.deniedAddedNote', { name: c.title })
        : t('connect.local.deniedExistingNote', { name: c.title });
  return (
    <FlowActionRow
      title={t('connect.local.deniedTitle')}
      description={detail}
      note={!canApprove ? t('connect.local.noHostNote') : undefined}
      disabled={disabled}
      secondary={
        onCancel ? { label: t('connect.cancel'), disabled: c.busy, onClick: onCancel } : undefined
      }
      primary={{
        label: c.busy ? t('connect.local.allowing') : t('connect.local.reviewAgain'),
        busy: c.busy,
        disabled: !canApprove,
        onClick: () => void c.handleLocalAllow(),
      }}
    />
  );
}

/** Flat permission-review group shown inside `.plugin-flow-group` for L2–L4 / permissioned bundles. */
export function ConnectReviewStep({
  c,
  disabled = false,
}: {
  c: ConnectController;
  disabled?: boolean;
}) {
  const { t } = useTranslation('plugins');
  const label = c.busy
    ? t('connect.review.installing')
    : t('connect.review.install', { name: c.title });
  return (
    <>
      <FlowActionRow
        title={t('connect.review.title')}
        description={t('connect.review.subtitle')}
        disabled={disabled}
        primary={{
          label,
          busy: c.busy,
          disabled: !c.preview,
          onClick: () => void c.handleReviewInstall(),
        }}
      />
      {c.preview || c.inlineError ? (
        <div className="plugin-flow-row-stack">
          {c.preview ? <PluginInstallPreviewView preview={c.preview} /> : null}
          <StepInlineError message={c.inlineError} />
        </div>
      ) : null}
    </>
  );
}

/** Renders the flat `.plugin-flow-group` rows for all four local-runtime connect steps. */
export function LocalConnectSteps({
  step,
  ...props
}: LocalStepProps & {
  step: 'localCheck' | 'localMissing' | 'localReady' | 'localDenied';
}) {
  const { t } = useTranslation('plugins');
  switch (step) {
    case 'localCheck':
      return <ConnectLoadingStep text={t('connect.local.checking', { name: props.c.title })} />;
    case 'localMissing':
      return <LocalMissingStep c={props.c} disabled={props.disabled === true} />;
    case 'localReady':
      return <LocalReadyStep {...props} />;
    case 'localDenied':
      return <LocalDeniedStep {...props} />;
  }
}
