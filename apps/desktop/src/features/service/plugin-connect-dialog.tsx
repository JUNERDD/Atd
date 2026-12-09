import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { ExternalLink } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import { Dialog, DialogContent, DialogFooter } from '@atd/ui/components/dialog';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { Spinner } from '@atd/ui/components/spinner';
import { showErrorToast } from '../../components/toast-store';
import { subscribePluginConnect, type PluginConnectRequest } from './plugin-connect-bus';
import {
  ConnectReviewStep,
  LocalConnectBody,
  LocalConnectFooter,
} from './plugin-connect-local-steps';
import {
  BrowserWaitingStep,
  ConnectLoadErrorStep,
  ConnectLoadingStep,
  ConnectSuccessStep,
  FormConfigStep,
  InstantAddStep,
  OAuthAccountStep,
  PluginConnectIdentity,
  RetrySignInStep,
  TenantLoginStep,
} from './plugin-connect-steps';
import { usePluginConnect } from './use-plugin-connect';
import { canConfirmMcpApproval } from './use-service-mcp';

function openExternalUrl(url: string) {
  const open = window.desktop?.agent?.openLink(url);
  if (open) void open.catch((error: unknown) => showErrorToast(error));
}

function PluginConnectSheet({
  request,
  onClose,
  onOpenPlugin,
  closeRef,
}: {
  request: PluginConnectRequest;
  onClose: () => void;
  onOpenPlugin?: ((pluginId: string) => void) | undefined;
  closeRef: RefObject<(() => void) | null>;
}) {
  const { t } = useTranslation('plugins');
  const formId = useId();
  const c = usePluginConnect(request, onClose, onOpenPlugin);
  const { step, busy, title, tagline, entry, authUrl, close } = c;
  const canApprove = canConfirmMcpApproval();
  const existingOAuth = c.installed && !c.addedInSession;

  useLayoutEffect(() => {
    closeRef.current = close;
    return () => {
      closeRef.current = null;
    };
  }, [close, closeRef]);

  const outlineBtn = (label: string, onClick = close, lockWhileBusy = true) => (
    <Button type="button" variant="outline" disabled={lockWhileBusy && busy} onClick={onClick}>
      {label}
    </Button>
  );
  const primaryBtn = (
    label: string,
    opts: { onClick?: () => void; form?: string; disabled?: boolean } = {},
  ) => (
    <Button
      type={opts.form ? 'submit' : 'button'}
      form={opts.form}
      disabled={busy || opts.disabled}
      aria-busy={busy || undefined}
      onClick={opts.onClick}
    >
      {busy ? <Spinner data-icon="inline-start" /> : null}
      {label}
    </Button>
  );

  let body: ReactNode;
  let footer: ReactNode;

  switch (step) {
    case 'loading':
      body = (
        <ConnectLoadingStep
          text={title ? t('connect.loading', { name: title }) : t('connect.loadingGeneric')}
        />
      );
      footer = outlineBtn(t('connect.cancel'), close, false);
      break;
    case 'loadError':
      body = <ConnectLoadErrorStep name={title} />;
      footer = (
        <>
          {outlineBtn(t('connect.cancel'), close, false)}
          {primaryBtn(t('connect.retry'), { onClick: c.retryLoad })}
        </>
      );
      break;
    case 'review':
      body = <ConnectReviewStep preview={c.preview} error={c.inlineError} />;
      footer = (
        <>
          {outlineBtn(t('connect.cancel'))}
          {primaryBtn(
            busy ? t('connect.review.installing') : t('connect.review.install', { name: title }),
            { disabled: !c.preview, onClick: () => void c.handleReviewInstall() },
          )}
        </>
      );
      break;
    case 'instant':
      body = <InstantAddStep name={title} summary={c.summary} error={c.inlineError} />;
      footer = (
        <>
          {outlineBtn(t('connect.cancel'))}
          {primaryBtn(
            busy ? t('connect.instant.adding') : t('connect.instant.action', { name: title }),
            { onClick: () => void c.handleInstantAdd() },
          )}
        </>
      );
      break;
    case 'account':
      body = (
        <OAuthAccountStep
          name={title}
          installed={existingOAuth}
          authOptional={entry?.authOptional === true}
          error={c.inlineError}
        />
      );
      footer = (
        <>
          {existingOAuth ? (
            outlineBtn(t('connect.cancel'))
          ) : (
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => void c.handleOAuthSkip()}
            >
              {entry?.authOptional
                ? t('connect.oauth.skipSignIn')
                : t('connect.oauth.addWithoutSignIn')}
            </Button>
          )}
          {primaryBtn(
            busy
              ? t('connect.oauth.connecting')
              : existingOAuth
                ? t('connect.oauth.connect', { name: title })
                : t('connect.oauth.addAndConnect', { name: title }),
            { onClick: () => void c.handleOAuthPrimary() },
          )}
        </>
      );
      break;
    case 'browser':
    case 'tenantBrowser':
      body = (
        <BrowserWaitingStep
          name={title}
          authMode={c.authMode}
          busy={busy}
          onCompleteManual={(input) => void c.handleManualAuthComplete(input)}
        />
      );
      footer = (
        <>
          {outlineBtn(t('connect.cancel'), close, false)}
          {authUrl ? (
            <Button type="button" variant="secondary" onClick={() => openExternalUrl(authUrl)}>
              {t('connect.browser.reopen')}
              <ExternalLink data-icon="inline-end" aria-hidden="true" />
            </Button>
          ) : null}
        </>
      );
      break;
    case 'retry':
      body = <RetrySignInStep name={title} addedInSession={c.addedInSession} />;
      footer = (
        <>
          {c.authOrigin === 'tenant'
            ? outlineBtn(t('connect.back'), c.backToForm)
            : outlineBtn(t('connect.later'))}
          {primaryBtn(t('connect.retry'), { onClick: () => void c.handleRetryAuth() })}
        </>
      );
      break;
    case 'form':
      body = (
        <FormConfigStep
          formId={formId}
          fields={c.fields}
          draft={c.draft}
          issues={c.issues}
          cleared={c.cleared}
          storedSettings={c.storedSettings}
          busy={busy}
          error={c.inlineError}
          onChange={c.setField}
          onToggleClear={c.toggleSecretClear}
          onSubmit={() => c.handleFormSubmit(formId)}
        />
      );
      footer = (
        <>
          {outlineBtn(t('connect.cancel'))}
          {primaryBtn(busy ? t('connect.form.saving') : t('connect.form.saveAndConnect'), {
            form: formId,
          })}
        </>
      );
      break;
    case 'tenantLogin':
      body = <TenantLoginStep name={title} error={c.inlineError} />;
      footer = (
        <>
          {outlineBtn(t('connect.back'), c.backToForm)}
          {primaryBtn(
            busy ? t('connect.oauth.connecting') : t('connect.form.tenantLogin', { name: title }),
            { onClick: () => void c.handleTenantLogin() },
          )}
        </>
      );
      break;
    case 'localCheck':
    case 'localMissing':
    case 'localReady':
    case 'localDenied':
      body = (
        <LocalConnectBody
          step={step}
          title={title}
          addedInSession={c.addedInSession}
          usesBundledRuntime={c.usesBundledRuntime}
          prereqs={c.prereqs}
          inlineError={c.inlineError}
          deniedReason={c.deniedReason}
        />
      );
      footer = (
        <LocalConnectFooter
          step={step}
          busy={busy}
          installed={c.installed}
          canApprove={canApprove}
          close={close}
          onRecheck={() => void c.handleRecheckPrereqs()}
          onAllow={() => void c.handleLocalAllow()}
          outlineBtn={outlineBtn}
          primaryBtn={primaryBtn}
        />
      );
      break;
    case 'success':
    case 'tenantSuccess':
      body = (
        <ConnectSuccessStep
          name={title}
          addedOnly={entry?.setupKind === 'instant' && !c.serverId}
        />
      );
      footer = outlineBtn(t('connect.done'), close, false);
      break;
    default: {
      const _exhaustive: never = step;
      body = _exhaustive;
      footer = null;
    }
  }

  return (
    <>
      <PluginConnectIdentity
        icon={entry?.icon ?? null}
        category={entry?.category}
        title={title}
        tagline={tagline}
      />
      <ScrollArea className="panel-dialog-scroll" gutter="stable" scrollShadow>
        <div className="panel-dialog-body overflow-x-clip">{body}</div>
      </ScrollArea>
      <DialogFooter className="flex-wrap">{footer}</DialogFooter>
    </>
  );
}

/**
 * Global one-step Add & Connect sheet (`App / Add and connect sheet · Rhea`, Figma `5168:425`).
 * Mounted once in both the Task Panel and Settings windows; subscribes to `plugin-connect-bus` and
 * mounts the active sheet only while a request is open.
 */
export function PluginConnectDialog({
  onOpenPlugin,
}: {
  onOpenPlugin?: (pluginId: string) => void;
} = {}) {
  const [active, setActive] = useState<{ key: number; request: PluginConnectRequest } | null>(null);
  const closeRef = useRef<(() => void) | null>(null);

  useEffect(
    () =>
      subscribePluginConnect((request) => {
        setActive((current) => ({ key: (current?.key ?? 0) + 1, request }));
      }),
    [],
  );

  return (
    <Dialog
      open={active !== null}
      onOpenChange={(open) => {
        if (open) return;
        if (closeRef.current) closeRef.current();
        else setActive(null);
      }}
    >
      <DialogContent material="backdrop" className="panel-dialog">
        {active ? (
          <PluginConnectSheet
            key={active.key}
            request={active.request}
            onClose={() => setActive(null)}
            onOpenPlugin={onOpenPlugin}
            closeRef={closeRef}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
