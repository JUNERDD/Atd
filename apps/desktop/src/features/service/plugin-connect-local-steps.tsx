import { useEffect, useState, type ReactNode } from 'react';
import { Check, CircleAlert, Copy, ExternalLink, Sparkles, Terminal } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PluginInstallPreview } from '@atd/agent-contracts';
import { Alert, AlertDescription, AlertTitle } from '@atd/ui/components/alert';
import { Badge } from '@atd/ui/components/badge';
import { Button } from '@atd/ui/components/button';
import { showErrorToast } from '../../components/toast-store';
import type { ApprovalDenialReason, PrerequisiteCheckItem } from './plugin-connect-ops';
import {
  ConnectLoadingStep,
  SecurityDetailsDisclosure,
  StepInlineError,
} from './plugin-connect-steps';
import { PluginInstallPreviewView } from './plugin-install-preview';
import { canConfirmMcpApproval } from './use-service-mcp';

function openGuideLink(url: string) {
  const open = window.desktop?.agent?.openLink(url);
  if (open) void open.catch((error: unknown) => showErrorToast(error));
}

function PrerequisiteCard({ item }: { item: PrerequisiteCheckItem }) {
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
    <li className="flex flex-col gap-2 rounded-2xl border bg-muted/30 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium text-foreground">{label}</span>
        {item.label && item.label !== item.command ? (
          <Badge variant="outline" className="font-mono text-xs">
            {item.command}
          </Badge>
        ) : null}
      </div>
      {installCommand ? (
        <div className="flex items-center gap-2">
          <code className="min-w-0 flex-1 rounded-xl border bg-background px-2.5 py-1.5 font-mono text-xs break-all text-foreground">
            {installCommand}
          </code>
          <Button
            type="button"
            variant="outline"
            size="sm"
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
      {installUrl ? (
        <div>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="text-muted-foreground hover:text-foreground"
            onClick={() => openGuideLink(installUrl)}
          >
            {t('connect.local.installGuide')}
            <ExternalLink data-icon="inline-end" aria-hidden="true" />
          </Button>
        </div>
      ) : null}
      {item.authHint ? <p className="text-xs text-muted-foreground">{item.authHint}</p> : null}
    </li>
  );
}

/** Shown when one or more local prerequisite binaries are missing (`Connect / localMissing`). */
export function LocalMissingStep({
  name,
  prereqs,
}: {
  name: string;
  prereqs: readonly PrerequisiteCheckItem[];
}) {
  const { t } = useTranslation('plugins');
  const missing = prereqs.filter((item) => !item.ready);
  return (
    <>
      <Alert>
        <Terminal aria-hidden="true" />
        <AlertTitle>{t('connect.local.missingTitle')}</AlertTitle>
        <AlertDescription>{t('connect.local.missingDescription', { name })}</AlertDescription>
      </Alert>
      <ul className="flex flex-col gap-2.5">
        {missing.map((item) => (
          <PrerequisiteCard key={item.command} item={item} />
        ))}
      </ul>
    </>
  );
}

/** Shown when local prerequisites are satisfied (`localReady` and bundled-runtime `localBundled`). */
export function LocalReadyStep({
  name,
  prereqs,
  usesBundledRuntime,
  error,
}: {
  name: string;
  prereqs: readonly PrerequisiteCheckItem[];
  usesBundledRuntime: boolean;
  error: string;
}) {
  const { t } = useTranslation('plugins');
  const authHints = prereqs.flatMap((item) => (item.authHint ? [item.authHint] : []));
  return (
    <>
      <p className="text-sm text-muted-foreground">
        {t('connect.local.readyDescription', { name })}
      </p>
      {usesBundledRuntime ? (
        <Alert>
          <Sparkles aria-hidden="true" />
          <AlertTitle>{t('connect.local.bundledTitle')}</AlertTitle>
          <AlertDescription>{t('connect.local.bundledDescription')}</AlertDescription>
        </Alert>
      ) : null}
      {authHints.map((hint) => (
        <p key={hint} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ))}
      <SecurityDetailsDisclosure name={name} />
      {!canConfirmMcpApproval() ? (
        <p className="text-xs text-muted-foreground">{t('connect.local.noHostNote')}</p>
      ) : null}
      <StepInlineError message={error} />
    </>
  );
}

/** Shown when native macOS LaunchApprovals confirmation was declined or interrupted (`localDenied`). */
export function LocalDeniedStep({
  name,
  addedInSession,
  reason,
}: {
  name: string;
  addedInSession: boolean;
  reason: ApprovalDenialReason | null;
}) {
  const { t } = useTranslation('plugins');
  const detail =
    reason === 'busy' || reason === 'changed' || reason === 'unavailable'
      ? t(`connect.local.deniedReasons.${reason}`)
      : addedInSession
        ? t('connect.local.deniedAddedNote', { name })
        : t('connect.local.deniedExistingNote', { name });
  return (
    <Alert>
      <CircleAlert aria-hidden="true" />
      <AlertTitle>{t('connect.local.deniedTitle')}</AlertTitle>
      <AlertDescription>{detail}</AlertDescription>
    </Alert>
  );
}

/** Full permission-review preview shown inside the connect sheet for L2–L4 / permissioned bundles. */
export function ConnectReviewStep({
  preview,
  error,
}: {
  preview: PluginInstallPreview | null;
  error: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {preview ? <PluginInstallPreviewView preview={preview} /> : null}
      <StepInlineError message={error} />
    </div>
  );
}

/** Renders the body of the four local-runtime connect steps. */
export function LocalConnectBody({
  step,
  title,
  addedInSession,
  usesBundledRuntime,
  prereqs,
  inlineError,
  deniedReason,
}: {
  step: 'localCheck' | 'localMissing' | 'localReady' | 'localDenied';
  title: string;
  addedInSession: boolean;
  usesBundledRuntime: boolean;
  prereqs: readonly PrerequisiteCheckItem[];
  inlineError: string;
  deniedReason: ApprovalDenialReason | null;
}) {
  const { t } = useTranslation('plugins');
  if (step === 'localCheck')
    return <ConnectLoadingStep text={t('connect.local.checking', { name: title })} />;
  if (step === 'localMissing') return <LocalMissingStep name={title} prereqs={prereqs} />;
  if (step === 'localReady') {
    return (
      <LocalReadyStep
        name={title}
        prereqs={prereqs}
        usesBundledRuntime={usesBundledRuntime}
        error={inlineError}
      />
    );
  }
  return <LocalDeniedStep name={title} addedInSession={addedInSession} reason={deniedReason} />;
}

/** Renders the footer actions of the four local-runtime connect steps. */
export function LocalConnectFooter({
  step,
  busy,
  installed,
  canApprove,
  close,
  onRecheck,
  onAllow,
  outlineBtn,
  primaryBtn,
}: {
  step: 'localCheck' | 'localMissing' | 'localReady' | 'localDenied';
  busy: boolean;
  installed: boolean;
  canApprove: boolean;
  close: () => void;
  onRecheck: () => void;
  onAllow: () => void;
  outlineBtn: (label: string, onClick?: () => void, lockWhileBusy?: boolean) => ReactNode;
  primaryBtn: (
    label: string,
    opts?: { onClick?: () => void; disabled?: boolean; form?: string },
  ) => ReactNode;
}) {
  const { t } = useTranslation('plugins');
  if (step === 'localCheck') return <>{outlineBtn(t('connect.cancel'), close, false)}</>;
  if (step === 'localMissing') {
    return (
      <>
        {outlineBtn(t('connect.cancel'))}
        {primaryBtn(t('connect.local.checkAgain'), { onClick: onRecheck })}
      </>
    );
  }
  if (step === 'localReady') {
    return (
      <>
        {outlineBtn(t('connect.cancel'))}
        {primaryBtn(
          busy
            ? t('connect.local.allowing')
            : installed
              ? t('connect.local.reviewAndAllow')
              : t('connect.local.addAndAllow'),
          { disabled: !canApprove, onClick: onAllow },
        )}
      </>
    );
  }
  return (
    <>
      {outlineBtn(t('connect.later'))}
      {primaryBtn(t('connect.local.reviewAgain'), { disabled: !canApprove, onClick: onAllow })}
    </>
  );
}
