import { useState } from 'react';
import { CheckCircle2, ChevronDown, CircleAlert, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { MarketplaceCategory, PluginSettings, SettingField } from '@atd/agent-contracts';
import { Alert, AlertDescription, AlertTitle } from '@atd/ui/components/alert';
import { Button } from '@atd/ui/components/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@atd/ui/components/collapsible';
import { DialogDescription, DialogHeader, DialogTitle } from '@atd/ui/components/dialog';
import { Input } from '@atd/ui/components/input';
import { Label } from '@atd/ui/components/label';
import { Spinner } from '@atd/ui/components/spinner';
import { MarketplaceBrand } from './marketplace-brand';
import type { SettingDraft, SettingIssue } from './plugin-settings-draft';
import { SettingFields } from './plugin-settings-fields';

/** Fixed sheet header (`App / Plugin connection identity · Rhea`, Figma `5195:2699`). */
export function PluginConnectIdentity({
  icon,
  category,
  title,
  tagline,
}: {
  icon: string | null;
  category?: MarketplaceCategory | undefined;
  title: string;
  tagline: string;
}) {
  return (
    <DialogHeader>
      <div className="flex min-w-0 items-center gap-3">
        <MarketplaceBrand icon={icon} category={category} name={title} size="md" />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <DialogTitle className="text-pretty whitespace-normal">{title}</DialogTitle>
          {tagline ? (
            <DialogDescription className="text-pretty whitespace-normal">
              {tagline}
            </DialogDescription>
          ) : (
            <DialogDescription className="sr-only">{title}</DialogDescription>
          )}
        </div>
      </div>
    </DialogHeader>
  );
}

export function StepInlineError({ message }: { message: string }) {
  if (!message) return null;
  return (
    <Alert variant="destructive">
      <CircleAlert aria-hidden="true" />
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  );
}

/** Collapsible "Security details" disclosure (`Connect / security`), shared across setup flows. */
export function SecurityDetailsDisclosure({ name }: { name: string }) {
  const { t } = useTranslation('plugins');
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="rounded-2xl border bg-muted/30">
      <CollapsibleTrigger asChild>
        <button
          type="button"
          className="group/security flex w-full items-center gap-2 px-3 py-2.5 text-left text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <ShieldCheck className="size-4 shrink-0" aria-hidden="true" />
          <span className="flex-1">{t('connect.security.trigger')}</span>
          <ChevronDown
            className="size-4 shrink-0 transition-transform group-data-[state=open]/security:rotate-180"
            aria-hidden="true"
          />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent className="border-t px-3 py-2.5 text-xs text-muted-foreground">
        <ul className="flex flex-col gap-1.5">
          <li>{t('connect.security.actions')}</li>
          <li>{t('connect.security.credentials')}</li>
          <li>{t('connect.security.control', { name })}</li>
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}

export function ConnectLoadingStep({ text }: { text: string }) {
  return (
    <div className="flex items-center gap-2.5 rounded-2xl border bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
      <Spinner />
      <span>{text}</span>
    </div>
  );
}

export function ConnectLoadErrorStep({ name }: { name: string }) {
  const { t } = useTranslation('plugins');
  return (
    <Alert variant="destructive">
      <CircleAlert aria-hidden="true" />
      <AlertTitle>{t('connect.loadError.title', { name })}</AlertTitle>
      <AlertDescription>{t('connect.loadError.description')}</AlertDescription>
    </Alert>
  );
}

export function InstantAddStep({
  name,
  summary,
  error,
}: {
  name: string;
  summary: string;
  error: string;
}) {
  const { t } = useTranslation('plugins');
  return (
    <>
      <p className="text-sm text-muted-foreground">
        {summary || t('connect.instant.body', { name })}
      </p>
      <SecurityDetailsDisclosure name={name} />
      <StepInlineError message={error} />
    </>
  );
}

export function OAuthAccountStep({
  name,
  installed,
  authOptional,
  error,
}: {
  name: string;
  installed: boolean;
  authOptional: boolean;
  error: string;
}) {
  const { t } = useTranslation('plugins');
  return (
    <>
      <p className="text-sm text-muted-foreground">
        {installed ? t('connect.oauth.authBody', { name }) : t('connect.oauth.addBody', { name })}
      </p>
      {!installed && authOptional ? (
        <p className="text-xs text-muted-foreground">{t('connect.oauth.optionalNote')}</p>
      ) : null}
      <SecurityDetailsDisclosure name={name} />
      <StepInlineError message={error} />
    </>
  );
}

export function BrowserWaitingStep({
  name,
  authMode,
  busy,
  onCompleteManual,
}: {
  name: string;
  authMode: string;
  busy: boolean;
  onCompleteManual: (input: string) => void;
}) {
  const { t } = useTranslation('plugins');
  const [manualInput, setManualInput] = useState('');
  return (
    <>
      <div className="flex items-start gap-3 rounded-2xl border bg-muted/30 p-4">
        <Spinner className="mt-0.5 shrink-0" />
        <div className="flex min-w-0 flex-col gap-1">
          <p className="text-sm font-medium text-foreground">{t('connect.browser.title')}</p>
          <p className="text-sm text-muted-foreground">
            {t('connect.browser.description', { name })}
          </p>
        </div>
      </div>
      {authMode === 'manual-redirect' ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy && manualInput.trim()) onCompleteManual(manualInput);
          }}
        >
          <Label htmlFor="plugin-connect-manual-auth">{t('connect.browser.manualLabel')}</Label>
          <div className="flex items-center gap-2">
            <Input
              id="plugin-connect-manual-auth"
              value={manualInput}
              disabled={busy}
              autoComplete="off"
              spellCheck={false}
              placeholder={t('connect.browser.manualPlaceholder')}
              onChange={(event) => setManualInput(event.target.value)}
            />
            <Button type="submit" size="sm" disabled={busy || !manualInput.trim()}>
              {t('connect.browser.manualSubmit')}
            </Button>
          </div>
        </form>
      ) : null}
    </>
  );
}

export function RetrySignInStep({
  name,
  addedInSession,
}: {
  name: string;
  addedInSession: boolean;
}) {
  const { t } = useTranslation('plugins');
  return (
    <Alert>
      <CircleAlert aria-hidden="true" />
      <AlertTitle>{t('connect.retryStep.title')}</AlertTitle>
      <AlertDescription>
        {addedInSession
          ? t('connect.retryStep.addedNote', { name })
          : t('connect.retryStep.existingNote')}
      </AlertDescription>
    </Alert>
  );
}

export function FormConfigStep({
  formId,
  fields,
  draft,
  issues,
  cleared,
  storedSettings,
  busy,
  error,
  onChange,
  onToggleClear,
  onSubmit,
}: {
  formId: string;
  fields: readonly SettingField[];
  draft: SettingDraft;
  issues: Readonly<Record<string, SettingIssue>>;
  cleared: ReadonlySet<string>;
  storedSettings: PluginSettings | null;
  busy: boolean;
  error: string;
  onChange: (key: string, value: string | boolean) => void;
  onToggleClear: (key: string) => void;
  onSubmit: () => void;
}) {
  const { t } = useTranslation('plugins');
  const secrets = storedSettings
    ? {
        isSet: (key: string) => storedSettings.values[key]?.set === true,
        cleared,
        toggle: onToggleClear,
      }
    : undefined;
  return (
    <form
      id={formId}
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) onSubmit();
      }}
    >
      {fields.length ? (
        <div className="flex flex-col gap-3.5">
          <SettingFields
            fields={fields}
            draft={draft}
            issues={issues}
            idPrefix={formId}
            disabled={false}
            pending={busy}
            {...(secrets ? { secrets } : {})}
            onChange={onChange}
          />
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{t('connect.form.noFields')}</p>
      )}
      <p className="text-xs text-muted-foreground">{t('connect.form.note')}</p>
      <StepInlineError message={error} />
    </form>
  );
}

export function TenantLoginStep({ name, error }: { name: string; error: string }) {
  const { t } = useTranslation('plugins');
  return (
    <>
      <Alert>
        <CheckCircle2 aria-hidden="true" />
        <AlertTitle>{t('connect.form.tenantSavedTitle')}</AlertTitle>
        <AlertDescription>{t('connect.form.tenantSavedBody', { name })}</AlertDescription>
      </Alert>
      <SecurityDetailsDisclosure name={name} />
      <StepInlineError message={error} />
    </>
  );
}

export function ConnectSuccessStep({ name, addedOnly }: { name: string; addedOnly: boolean }) {
  const { t } = useTranslation('plugins');
  return (
    <div className="flex items-start gap-3 rounded-2xl border bg-muted/30 p-4">
      <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" />
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-sm font-medium text-foreground">
          {addedOnly
            ? t('connect.success.addedTitle', { name })
            : t('connect.success.title', { name })}
        </p>
        <p className="text-sm text-muted-foreground">
          {t('connect.success.description', { name })}
        </p>
      </div>
    </div>
  );
}
