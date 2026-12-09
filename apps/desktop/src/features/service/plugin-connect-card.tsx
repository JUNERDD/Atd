import { useEffect, useId, useMemo, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { PluginDetail, PluginInstallPreview } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import { showErrorToast } from '../../components/toast-store';
import { useSettingsUnsavedChanges } from '../settings/settings-unsaved-changes';
import { FormConfigStep } from './plugin-connect-form-step';
import { LocalConnectSteps } from './plugin-connect-local-steps';
import { ConnectReviewStep } from './plugin-connect-review';
import type { ConnectStep, PluginConnectTarget } from './plugin-connect-ops';
import { ConnectLoadingPlaceholder } from './plugin-connect-placeholder';
import { resolveConnectLoadingVariant } from './plugin-connect-session';
import {
  BrowserWaitingStep,
  ConnectLoadErrorStep,
  ConnectSuccessStep,
  InstantAddStep,
  OAuthAccountStep,
  PrimaryStepButton,
  RetrySignInStep,
  TenantLoginStep,
} from './plugin-connect-steps';
import { settingDraft } from './plugin-settings-draft';
import { usePluginConnect } from './use-plugin-connect';
import { canConfirmMcpApproval } from './use-service-mcp';
import './plugin-page-flow.css';

function openExternalUrl(url: string) {
  const open = window.desktop?.agent?.openLink(url);
  if (open) void open.catch((error: unknown) => showErrorToast(error));
}

export interface PluginConnectRenderSlot {
  step: ConnectStep;
  busy: boolean;
  installed: boolean;
  preview: PluginInstallPreview | null;
  previewLoading: boolean;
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
    case 'localCheck':
      body = (
        <ConnectLoadingPlaceholder
          variant={step === 'localCheck' ? 'local' : resolveConnectLoadingVariant(target, entry)}
          label={
            step === 'localCheck'
              ? t('connect.local.checking', { name: title })
              : title
                ? t('connect.loading', { name: title })
                : t('connect.loadingGeneric')
          }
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
          <p className="plugin-text-subtle text-xs">{t('connect.oauth.optionalNote')}</p>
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
    previewLoading: c.previewLoading,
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
