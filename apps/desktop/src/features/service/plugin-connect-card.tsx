import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type {
  MarketplaceCatalogEntry,
  PluginDetail,
  PluginInstallPreview,
} from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import { showErrorToast } from '../../components/toast-store';
import { useSettingsUnsavedChanges } from '../settings/settings-unsaved-changes';
import { FormConfigStep } from './plugin-connect-form-step';
import { ConnectReviewStep, LocalConnectSteps } from './plugin-connect-local-steps';
import type { ConnectStep, PluginConnectTarget } from './plugin-connect-ops';
import {
  BrowserWaitingStep,
  ConnectLoadErrorStep,
  ConnectLoadingStep,
  ConnectSuccessStep,
  InstantAddStep,
  OAuthAccountStep,
  PrimaryStepButton,
  RetrySignInStep,
  TenantLoginStep,
} from './plugin-connect-steps';
import { settingDraft } from './plugin-settings-draft';
import { pickMarketplaceText } from './use-marketplace-catalog';
import { usePluginConnect } from './use-plugin-connect';
import { COMPONENT_KINDS, usePluginLabels } from './use-plugin-labels';
import { canConfirmMcpApproval } from './use-service-mcp';
import './plugin-page-flow.css';

const METHOD_KEYS = {
  instant: 'connect.preinstall.methodInstant',
  oauth: 'connect.preinstall.methodOauth',
  form: 'connect.preinstall.methodForm',
  local: 'connect.preinstall.methodLocal',
} as const satisfies Record<MarketplaceCatalogEntry['setupKind'], string>;

function openExternalUrl(url: string) {
  const open = window.desktop?.agent?.openLink(url);
  if (open) void open.catch((error: unknown) => showErrorToast(error));
}

export interface PluginConnectRenderSlot {
  step: ConnectStep;
  busy: boolean;
  installed: boolean;
  preview: PluginInstallPreview | null;
  headerActions: ReactNode | null;
  body: ReactNode | null;
}

interface PluginConnectBaseProps {
  target: PluginConnectTarget;
  focusConfig?: boolean;
  disabled?: boolean;
  onInstalled: (detail: PluginDetail) => void;
  onConnected?: () => void;
  onDeferredToSettings?: () => void;
  onBack: () => void;
}

/**
 * Render-prop session driving Scheme A's in-page connection flow on `ExtensionPluginPage`. Splits
 * idle uninstalled OAuth/instant primary actions into `headerActions` so no empty card renders,
 * and puts every active setup/error/waiting/form/local/review step into one flat `.plugin-flow-group`.
 */
export function PluginConnectSession({
  target,
  focusConfig = false,
  disabled = false,
  onInstalled,
  onConnected,
  onDeferredToSettings,
  onCancel,
  onBack: _onBack,
  children,
}: PluginConnectBaseProps & {
  onCancel?: () => void;
  children: (slot: PluginConnectRenderSlot) => ReactNode;
}): ReactNode {
  const { t } = useTranslation('plugins');
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const c = usePluginConnect(target, {
    onInstalled,
    ...(onConnected ? { onConnected } : {}),
    ...(onDeferredToSettings ? { onDeferredToSettings } : {}),
  });
  const { step, busy, title, entry, authUrl } = c;
  const canApprove = canConfirmMcpApproval();

  const initialDraft = useMemo(
    () => settingDraft(c.fields, (key) => c.storedSettings?.values[key]?.value),
    [c.fields, c.storedSettings],
  );
  const formDirty =
    step === 'form' &&
    (c.cleared.size > 0 ||
      c.fields.some((field) => c.draft[field.key] !== initialDraft[field.key]));
  useSettingsUnsavedChanges(formDirty);

  useEffect(() => {
    if (focusConfig && step === 'form') formRef.current?.scrollIntoView({ block: 'start' });
  }, [focusConfig, step]);

  const cancelProp = onCancel ? { onCancel } : {};
  let headerActions: ReactNode = null;
  let body: ReactNode = null;
  let groupRows: ReactNode = null;

  switch (step) {
    case 'loading':
      groupRows = (
        <ConnectLoadingStep
          text={title ? t('connect.loading', { name: title }) : t('connect.loadingGeneric')}
        />
      );
      break;
    case 'loadError':
      groupRows = <ConnectLoadErrorStep c={c} disabled={disabled} {...cancelProp} />;
      break;
    case 'review':
      groupRows = <ConnectReviewStep c={c} disabled={disabled} />;
      break;
    case 'instant':
      if (!c.installed && !c.inlineError) {
        headerActions = (
          <PrimaryStepButton
            label={
              busy ? t('connect.instant.adding') : t('connect.instant.action', { name: title })
            }
            busy={busy}
            disabled={disabled}
            onClick={() => void c.handleInstantAdd()}
          />
        );
      } else {
        groupRows = <InstantAddStep c={c} disabled={disabled} />;
      }
      break;
    case 'account':
      if (!c.installed && !c.inlineError) {
        headerActions = (
          <>
            {entry?.authOptional ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={disabled || busy}
                onClick={() => void c.handleOAuthSkip()}
              >
                {t('connect.oauth.skipSignIn')}
              </Button>
            ) : null}
            <PrimaryStepButton
              label={busy ? t('connect.oauth.connecting') : t('connect.oauth.addAndConnectShort')}
              busy={busy}
              disabled={disabled}
              onClick={() => void c.handleOAuthPrimary()}
            />
          </>
        );
        body = entry?.authOptional ? (
          <p className="text-xs text-muted-foreground">{t('connect.oauth.optionalNote')}</p>
        ) : null;
      } else {
        groupRows = <OAuthAccountStep c={c} disabled={disabled} {...cancelProp} />;
      }
      break;
    case 'browser':
    case 'tenantBrowser':
      groupRows = (
        <BrowserWaitingStep
          c={c}
          disabled={disabled}
          onCancel={onCancel ?? c.cancelBrowserWait}
          {...(authUrl ? { onReopen: () => openExternalUrl(authUrl) } : {})}
        />
      );
      break;
    case 'retry':
      groupRows = <RetrySignInStep c={c} disabled={disabled} {...cancelProp} />;
      break;
    case 'form':
      body = (
        <FormConfigStep
          formRef={formRef}
          formId={formId}
          c={c}
          disabled={disabled}
          {...cancelProp}
        />
      );
      break;
    case 'tenantLogin':
      groupRows = <TenantLoginStep c={c} disabled={disabled} />;
      break;
    case 'localCheck':
    case 'localMissing':
    case 'localReady':
    case 'localDenied':
      groupRows = (
        <LocalConnectSteps
          step={step}
          c={c}
          canApprove={canApprove}
          disabled={disabled}
          {...cancelProp}
        />
      );
      break;
    case 'success':
    case 'tenantSuccess':
      groupRows = <ConnectSuccessStep c={c} />;
      break;
  }

  if (groupRows) body = <div className="plugin-flow-group">{groupRows}</div>;

  return children({
    step,
    busy,
    installed: c.installed,
    preview: c.preview,
    headerActions,
    body,
  });
}

/** Standalone wrapper around `PluginConnectSession` for callers that render header actions inline. */
export function PluginConnectCard(props: PluginConnectBaseProps): ReactNode {
  return (
    <PluginConnectSession {...props}>
      {(slot) =>
        slot.body || slot.headerActions ? (
          <div className="flex min-w-0 flex-col gap-3">
            {slot.headerActions ? (
              <div className="flex flex-wrap items-center justify-end gap-2">
                {slot.headerActions}
              </div>
            ) : null}
            {slot.body}
          </div>
        ) : null
      }
    </PluginConnectSession>
  );
}

/** Borderless pre-install summary backed only by real catalog copy and loaded preview components. */
export function PluginPreinstallSummary({
  catalogEntry,
  preview,
  language,
}: {
  catalogEntry: MarketplaceCatalogEntry | null;
  preview: PluginInstallPreview | null;
  language: string;
}): ReactNode {
  const { t } = useTranslation('plugins');
  const labels = usePluginLabels();
  const components = preview?.plugin.components ?? [];
  const componentGroups = COMPONENT_KINDS.flatMap((kind) => {
    const names = components.filter((item) => item.kind === kind).map((item) => item.name);
    return names.length ? [{ kind, label: labels.count(kind, names.length), names }] : [];
  });
  const summary = catalogEntry ? pickMarketplaceText(catalogEntry.summary, language).trim() : '';
  const tagline = catalogEntry ? pickMarketplaceText(catalogEntry.tagline, language).trim() : '';
  const text =
    (summary && summary !== tagline ? summary : tagline) ||
    preview?.plugin.manifest.description?.trim() ||
    '';
  const metaParts = [
    ...(catalogEntry ? [t(METHOD_KEYS[catalogEntry.setupKind])] : []),
    ...componentGroups.map((group) => group.label),
  ];
  if (!text && componentGroups.length === 0 && metaParts.length === 0) return null;

  return (
    <div className="plugin-preinstall-summary">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="font-medium">{t('connect.preinstall.includedTitle')}</span>
        {metaParts.length ? <span>{metaParts.join(' · ')}</span> : null}
      </div>
      {text ? <p className="text-sm leading-relaxed text-muted-foreground">{text}</p> : null}
      {componentGroups.length ? (
        <ul className="m-0 flex list-none flex-col gap-1 p-0 text-xs text-muted-foreground">
          {componentGroups.map((group) => (
            <li key={group.kind} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span>{group.label}</span>
              <span className="font-mono text-foreground">{group.names.join(', ')}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** Quiet single-line borderless security note with inline expandable details. */
export function QuietSecurityNote({ name }: { name: string }): ReactNode {
  const { t } = useTranslation('plugins');
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  return (
    <div className="plugin-security-note">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <ShieldCheck className="size-3.5 shrink-0" aria-hidden="true" />
        <span>{t('connect.security.summary')}</span>
        <button
          type="button"
          className="cursor-pointer rounded-sm text-xs text-muted-foreground underline underline-offset-2 transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          aria-expanded={open}
          aria-controls={detailsId}
          onClick={() => setOpen((current) => !current)}
        >
          {open ? t('connect.security.less') : t('connect.security.more')}
        </button>
      </div>
      {open ? (
        <ul
          id={detailsId}
          className="m-0 flex list-disc flex-col gap-1 pl-5 text-xs text-muted-foreground"
        >
          <li>{t('connect.security.actions')}</li>
          <li>{t('connect.security.credentials')}</li>
          <li>{t('connect.security.control', { name })}</li>
        </ul>
      ) : null}
    </div>
  );
}
