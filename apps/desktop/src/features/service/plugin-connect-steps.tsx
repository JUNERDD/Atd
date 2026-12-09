import { useId, useState, type ReactNode } from 'react';
import { CheckCircle2, CircleAlert, ExternalLink } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import { Input } from '@atd/ui/components/input';
import { Spinner } from '@atd/ui/components/spinner';
import type { usePluginConnect } from './use-plugin-connect';

export type ConnectController = ReturnType<typeof usePluginConnect>;

interface StepProps {
  c: ConnectController;
  disabled?: boolean;
  onCancel?: () => void;
}

interface ActionButton {
  label: string;
  busy?: boolean;
  disabled?: boolean;
  icon?: ReactNode;
  type?: 'button' | 'submit';
  onClick?: () => void;
}

export function PrimaryStepButton({
  label,
  busy = false,
  disabled = false,
  icon,
  type = 'button',
  onClick,
}: ActionButton) {
  return (
    <Button
      type={type}
      size="sm"
      disabled={busy || disabled}
      aria-busy={busy || undefined}
      onClick={onClick}
    >
      {busy ? <Spinner data-icon="inline-start" /> : icon}
      {label}
    </Button>
  );
}

export function StepInlineError({ message }: { message: string }) {
  if (!message) return null;
  return (
    <p role="alert" className="settings-inline-error">
      <CircleAlert aria-hidden="true" />
      <span>{message}</span>
    </p>
  );
}

export function FlowActionRow({
  title,
  description,
  note,
  icon,
  disabled = false,
  leadingAction,
  secondary,
  primary,
  error,
}: {
  title: ReactNode;
  description: ReactNode;
  note?: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
  leadingAction?: ReactNode;
  secondary?: ActionButton | undefined;
  primary?: ActionButton | undefined;
  error?: string | undefined;
}) {
  const hasActions = Boolean(leadingAction || secondary || primary);
  return (
    <>
      <div className="plugin-flow-row">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          {icon}
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium text-foreground">{title}</div>
            <div className="mt-0.5 text-xs text-muted-foreground">{description}</div>
            {note ? <div className="mt-1 text-xs text-muted-foreground">{note}</div> : null}
          </div>
        </div>
        {hasActions ? (
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {leadingAction}
            {secondary ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={Boolean(disabled || primary?.busy || secondary.disabled)}
                onClick={secondary.onClick}
              >
                {secondary.label}
              </Button>
            ) : null}
            {primary ? (
              <PrimaryStepButton {...primary} disabled={Boolean(disabled || primary.disabled)} />
            ) : null}
          </div>
        ) : null}
      </div>
      {error ? (
        <div className="plugin-flow-row">
          <StepInlineError message={error} />
        </div>
      ) : null}
    </>
  );
}

export function ConnectLoadingStep({ text }: { text: string }) {
  return (
    <div className="plugin-flow-row">
      <div className="flex min-w-0 items-center gap-2.5 text-sm text-muted-foreground">
        <Spinner />
        <span>{text}</span>
      </div>
    </div>
  );
}

export function ConnectLoadErrorStep({ c, disabled = false, onCancel }: StepProps) {
  const { t } = useTranslation('plugins');
  return (
    <FlowActionRow
      title={t('connect.loadError.title', { name: c.title })}
      description={t('connect.loadError.description')}
      icon={<CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />}
      disabled={disabled}
      secondary={onCancel ? { label: t('connect.cancel'), onClick: onCancel } : undefined}
      primary={{ label: t('connect.retry'), busy: c.busy, onClick: c.retryLoad }}
    />
  );
}

export function InstantAddStep({ c, disabled = false }: StepProps) {
  const { t } = useTranslation('plugins');
  return (
    <FlowActionRow
      title={t('connect.instant.action', { name: c.title })}
      description={c.summary || t('connect.instant.body', { name: c.title })}
      disabled={disabled}
      error={c.inlineError}
      primary={{
        label: c.busy
          ? t('connect.instant.adding')
          : t('connect.instant.action', { name: c.title }),
        busy: c.busy,
        onClick: () => void c.handleInstantAdd(),
      }}
    />
  );
}

export function OAuthAccountStep({ c, disabled = false, onCancel }: StepProps) {
  const { t } = useTranslation('plugins');
  const installed = c.installed;
  const authOptional = c.entry?.authOptional === true;
  const secondary =
    !installed && authOptional
      ? {
          label: t('connect.oauth.skipSignIn'),
          onClick: () => void c.handleOAuthSkip(),
        }
      : installed && onCancel
        ? { label: t('connect.cancel'), onClick: onCancel }
        : undefined;
  return (
    <FlowActionRow
      title={
        installed
          ? t('connect.oauth.signedOutTitle', { name: c.title })
          : t('connect.oauth.addAndConnect', { name: c.title })
      }
      description={
        installed
          ? t('connect.oauth.authBody', { name: c.title })
          : t('connect.oauth.addBody', { name: c.title })
      }
      note={!installed && authOptional ? t('connect.oauth.optionalNote') : undefined}
      disabled={disabled}
      error={c.inlineError}
      secondary={secondary}
      primary={{
        label: c.busy
          ? t('connect.oauth.connecting')
          : installed
            ? t('connect.oauth.signInAction', { name: c.title })
            : t('connect.oauth.addAndConnectShort'),
        busy: c.busy,
        onClick: () => void c.handleOAuthPrimary(),
      }}
    />
  );
}

export function BrowserWaitingStep({
  c,
  disabled = false,
  onCancel,
  onReopen,
}: StepProps & { onCancel: () => void; onReopen?: () => void }) {
  const { t } = useTranslation('plugins');
  const manualFormId = useId();
  const [manualOpen, setManualOpen] = useState(false);
  const [manualInput, setManualInput] = useState('');
  const locked = c.busy || disabled;
  return (
    <div className="plugin-flow-row-stack">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <Spinner className="shrink-0 text-status-blue" />
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground">{t('connect.browser.title')}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {t('connect.browser.description', { name: c.title })}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button type="button" variant="ghost" size="sm" disabled={locked} onClick={onCancel}>
            {t('connect.cancel')}
          </Button>
          {onReopen ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={locked}
              onClick={onReopen}
            >
              {t('connect.browser.reopen')}
              <ExternalLink data-icon="inline-end" aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      </div>
      {c.authMode === 'manual-redirect' ? (
        <>
          <button
            type="button"
            className="self-start rounded-sm text-xs text-muted-foreground underline-offset-2 transition-colors outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            aria-expanded={manualOpen}
            aria-controls={manualFormId}
            onClick={() => setManualOpen((open) => !open)}
          >
            {manualOpen ? t('connect.browser.manualHide') : t('connect.browser.manualToggle')}
          </button>
          {manualOpen ? (
            <form
              id={manualFormId}
              className="flex items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (!locked && manualInput.trim()) void c.handleManualAuthComplete(manualInput);
              }}
            >
              <Input
                value={manualInput}
                disabled={locked}
                autoComplete="off"
                spellCheck={false}
                aria-label={t('connect.browser.manualLabel')}
                placeholder={t('connect.browser.manualPlaceholder')}
                onChange={(event) => setManualInput(event.target.value)}
              />
              <Button type="submit" size="sm" disabled={locked || !manualInput.trim()}>
                {t('connect.browser.manualSubmit')}
              </Button>
            </form>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

export function RetrySignInStep({ c, disabled = false, onCancel }: StepProps) {
  const { t } = useTranslation('plugins');
  const secondary =
    c.authOrigin === 'tenant'
      ? { label: t('connect.back'), onClick: c.backToForm }
      : onCancel
        ? { label: t('connect.cancel'), onClick: onCancel }
        : undefined;
  return (
    <FlowActionRow
      title={t('connect.retryStep.title')}
      description={
        c.addedInSession
          ? t('connect.retryStep.addedNote', { name: c.title })
          : t('connect.retryStep.existingNote')
      }
      disabled={disabled}
      secondary={secondary}
      primary={{ label: t('connect.retry'), busy: c.busy, onClick: () => void c.handleRetryAuth() }}
    />
  );
}

export function TenantLoginStep({ c, disabled = false }: StepProps) {
  const { t } = useTranslation('plugins');
  return (
    <FlowActionRow
      title={t('connect.form.tenantSavedTitle')}
      description={t('connect.form.tenantSavedBody', { name: c.title })}
      disabled={disabled}
      error={c.inlineError}
      secondary={{ label: t('connect.back'), onClick: c.backToForm }}
      primary={{
        label: c.busy
          ? t('connect.oauth.connecting')
          : t('connect.form.tenantLogin', { name: c.title }),
        busy: c.busy,
        onClick: () => void c.handleTenantLogin(),
      }}
    />
  );
}

export function ConnectSuccessStep({ c }: { c: ConnectController }) {
  const { t } = useTranslation('plugins');
  const addedOnly = c.entry?.setupKind === 'instant' && !c.serverId;
  return (
    <FlowActionRow
      title={
        addedOnly
          ? t('connect.success.addedTitle', { name: c.title })
          : t('connect.success.title', { name: c.title })
      }
      description={t('connect.success.description', { name: c.title })}
      icon={
        <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-status-green" aria-hidden="true" />
      }
    />
  );
}
