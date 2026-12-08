import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PluginDetail, PluginInstallPreview } from '@atd/agent-contracts';
import { showToast } from '../../components/toast-store';
import { useConnectSessionLoader, useConnectStepWatchers } from './plugin-connect-auth-watch';
import type { PluginConnectRequest } from './plugin-connect-bus';
import {
  approveAndConnectLocal,
  completeManualOAuth,
  ensurePluginInstalled,
  humanizeFormError,
  installReviewedPlugin,
  prepareOAuthServer,
  ReviewRequiredError,
  saveAndProbeForm,
  startMcpBrowserAuth,
  validateConnectForm,
} from './plugin-connect-flows';
import {
  applyConnectField,
  checkLocalPrerequisites,
  initialConnectState,
  invalidatePluginQueries,
  resolveConnectCopy,
  resolveServerId,
  toggleConnectSecretClear,
  type ApprovalDenialReason,
  type ConnectState,
  type ConnectStep,
  type PrerequisiteCheckItem,
} from './plugin-connect-ops';
import { settingDraft } from './plugin-settings-draft';
import { useMarketplaceCatalog } from './use-marketplace-catalog';

export type { ApprovalDenialReason, ConnectStep, PrerequisiteCheckItem };

/**
 * React state machine for the one-step Add & Connect dialog (`App / Add and connect sheet · Rhea`).
 * Orchestrates `oauth`, `form`, `local`, and `instant` flows over `plugin-connect-ops.ts` and
 * `plugin-connect-flows.ts`, owning dialog state, browser-auth watching, and auto-close timing.
 */
export function usePluginConnect(
  request: PluginConnectRequest,
  onClose: () => void,
  onOpenPlugin?: (pluginId: string) => void,
) {
  const { t, i18n } = useTranslation('plugins');
  const language = i18n.resolvedLanguage ?? i18n.language;
  const catalog = useMarketplaceCatalog();
  const entry = useMemo(
    () => catalog.plugins.find((item) => item.id === request.pluginId) ?? null,
    [catalog.plugins, request.pluginId],
  );
  const [state, setState] = useState<ConnectState>(() => initialConnectState(request, entry));
  const [initTick, setInitTick] = useState(0);
  const aliveRef = useRef(true);
  const connectedRef = useRef(false);
  const inFlightRef = useRef(false);
  const initializedRef = useRef(state.step !== 'loading');
  const installedSyncRef = useRef(state.installed);
  const latestRef = useRef({ onClose, request, state, entry, title: '', language, t });
  const patch = (update: Partial<ConnectState> | ((prev: ConnectState) => ConnectState)) => {
    if (aliveRef.current)
      setState((prev) => (typeof update === 'function' ? update(prev) : { ...prev, ...update }));
  };

  const { title, tagline, summary } = resolveConnectCopy(
    entry,
    state.detail,
    request.pluginId,
    language,
  );
  const usesBundledRuntime = state.prereqs.some((item) => item.ready && item.via === 'bundled');
  useLayoutEffect(() => {
    latestRef.current = { onClose, request, state, entry, title, language, t };
  });

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const notifyConnected = () => {
    if (connectedRef.current) return;
    connectedRef.current = true;
    latestRef.current.request.onConnected?.();
  };

  const closeForSettingsEnable = () => {
    showToast({ kind: 'info', text: t('connect.review.installedToast', { name: title }) });
    onClose();
  };

  const finishConnected = (nextStep: 'success' | 'tenantSuccess', toastText?: string) => {
    void invalidatePluginQueries();
    const { title: currentTitle, t: translate } = latestRef.current;
    showToast({
      kind: 'info',
      text: toastText ?? translate('connect.connectedToast', { name: currentTitle }),
    });
    patch({ step: nextStep, busy: false, inlineError: '' });
  };

  useConnectSessionLoader({
    initializedRef,
    request,
    entry,
    catalogLoading: catalog.loading,
    language,
    initTick,
    onLoaded: (loaded) => {
      installedSyncRef.current = loaded.installed;
      patch({
        ...loaded,
        draft: settingDraft(loaded.fields, (key) => loaded.storedSettings?.values[key]?.value),
        issues: {},
        cleared: new Set(),
      });
    },
    onError: () => patch({ step: 'loadError' }),
  });

  useConnectStepWatchers(state.step, state.serverId, {
    onSuccessClose: () => {
      notifyConnected();
      latestRef.current.onClose();
    },
    onAuthReady: (target) => finishConnected(target),
    onAuthRetry: () => patch({ step: 'retry' }),
  });

  const run = async (action: () => Promise<void>, onError?: (error: unknown) => void) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    patch({ busy: true, inlineError: '' });
    try {
      await action();
    } catch (error) {
      if (error instanceof ReviewRequiredError) {
        patch({ preview: error.preview, step: 'review', inlineError: '' });
      } else {
        onError?.(error);
      }
    } finally {
      inFlightRef.current = false;
      patch({ busy: false });
    }
  };

  const recordInstalled = (res: {
    detail: PluginDetail | null;
    preview: PluginInstallPreview | null;
    added: boolean;
  }) => {
    installedSyncRef.current = true;
    patch({
      detail: res.detail,
      preview: res.added ? null : res.preview,
      installed: true,
      ...(res.added ? { addedInSession: true } : {}),
    });
  };

  const flowInput = () => {
    const cur = latestRef.current.state;
    return {
      pluginId: request.pluginId,
      installed: cur.installed,
      detail: cur.detail,
      preview: cur.preview,
      serverId: cur.serverId,
      entry,
      onInstalled: (detail: PluginDetail) =>
        recordInstalled({ detail, preview: null, added: true }),
      ...(onOpenPlugin ? { onOpenPlugin } : {}),
    };
  };

  const beginAuth = async (origin: 'oauth' | 'tenant', target: string) => {
    patch({ authOrigin: origin, serverId: target });
    const auth = await startMcpBrowserAuth(target);
    patch({ authUrl: auth.authorizationUrl, authMode: auth.mode });
    if (auth.authenticated)
      return finishConnected(origin === 'tenant' ? 'tenantSuccess' : 'success');
    patch({ busy: false, step: origin === 'tenant' ? 'tenantBrowser' : 'browser' });
  };

  const startExistingAuth = (origin: 'oauth' | 'tenant') =>
    run(
      async () => {
        const cur = latestRef.current.state;
        const target =
          cur.serverId ??
          (await resolveServerId(null, request.pluginId, cur.detail, cur.preview, entry).catch(
            () => null,
          ));
        if (!target) return patch({ step: 'loadError' });
        await beginAuth(origin, target);
      },
      () => patch({ step: 'retry' }),
    );

  const handleFormSubmit = (formId: string) => {
    const { fields, draft, cleared, storedSettings } = state;
    const checked = validateConnectForm(fields, draft, cleared, storedSettings);
    patch({ issues: checked.issues, inlineError: '' });
    if (checked.firstIssueKey) {
      document.getElementById(`${formId}-${checked.firstIssueKey}`)?.focus();
      return;
    }
    void run(
      async () => {
        const { outcome, preview, added } = await saveAndProbeForm({
          ...flowInput(),
          values: checked.values,
          fields,
          t,
        });
        recordInstalled({ detail: outcome.detail, preview, added });
        if (outcome.detail?.settings)
          patch({ storedSettings: outcome.detail.settings, cleared: new Set() });
        if (outcome.serverId) patch({ serverId: outcome.serverId });
        if (outcome.kind === 'deferredToSettings') return closeForSettingsEnable();
        if (outcome.kind === 'ready') finishConnected('success');
        else if (outcome.kind === 'tenantLogin')
          patch({ authOrigin: 'tenant', step: 'tenantLogin' });
        else if (outcome.kind === 'localReady') patch({ step: 'localReady' });
        else {
          patch({ inlineError: outcome.message });
          if (fields[0]) document.getElementById(`${formId}-${fields[0].key}`)?.focus();
        }
      },
      (error) => patch({ inlineError: humanizeFormError(error, fields, t) }),
    );
  };

  return {
    ...state,
    entry,
    title,
    tagline,
    summary,
    usesBundledRuntime,
    close: () => {
      if (state.step === 'success' || state.step === 'tenantSuccess') notifyConnected();
      onClose();
    },
    setField: (key: string, value: string | boolean) =>
      patch((prev) => applyConnectField(prev, key, value)),
    toggleSecretClear: (key: string) => patch((prev) => toggleConnectSecretClear(prev, key)),
    backToForm: () => patch({ inlineError: '', step: 'form' }),
    retryLoad: () => {
      initializedRef.current = false;
      patch({ step: 'loading', inlineError: '' });
      setInitTick((n) => n + 1);
    },
    handleReviewInstall: () =>
      run(
        async () => {
          if (!state.preview) return patch({ step: 'loadError' });
          const detail = await installReviewedPlugin(request.pluginId, state.preview, onOpenPlugin);
          recordInstalled({ detail, preview: null, added: true });
          closeForSettingsEnable();
        },
        () => patch({ inlineError: t('connect.loadError.description') }),
      ),
    handleInstantAdd: () =>
      run(
        async () => {
          recordInstalled(await ensurePluginInstalled({ ...flowInput(), enable: true }));
          finishConnected('success', t('connect.addedToast', { name: title }));
        },
        () => patch({ inlineError: t('connect.loadError.description') }),
      ),
    handleOAuthPrimary: () =>
      run(
        async () => {
          const res = await prepareOAuthServer(flowInput());
          recordInstalled(res);
          if (!res.serverId)
            return finishConnected('success', t('connect.addedToast', { name: title }));
          await beginAuth('oauth', res.serverId);
        },
        () =>
          patch(
            installedSyncRef.current
              ? { step: 'retry' }
              : { inlineError: t('connect.loadError.description') },
          ),
      ),
    handleOAuthSkip: () =>
      run(
        async () => {
          await ensurePluginInstalled({ ...flowInput(), enable: true });
          showToast({
            kind: 'info',
            text: t(
              entry?.authOptional ? 'connect.addedToast' : 'connect.addedWithoutSignInToast',
              { name: title },
            ),
          });
          if (entry?.authOptional) notifyConnected();
          onClose();
        },
        () => patch({ inlineError: t('connect.loadError.description') }),
      ),
    handleRetryAuth: () => startExistingAuth(state.authOrigin),
    handleTenantLogin: () => startExistingAuth('tenant'),
    handleManualAuthComplete: (input: string) =>
      run(
        async () => {
          if (!state.serverId || !input.trim()) return;
          if (await completeManualOAuth(state.serverId, input))
            finishConnected(state.authOrigin === 'tenant' ? 'tenantSuccess' : 'success');
          else patch({ step: 'retry' });
        },
        () => patch({ step: 'retry' }),
      ),
    handleFormSubmit,
    handleRecheckPrereqs: () =>
      run(
        async () => {
          patch({ step: 'localCheck' });
          const checked = await checkLocalPrerequisites(entry, state.preview, language);
          patch({ prereqs: checked.items, step: checked.allReady ? 'localReady' : 'localMissing' });
        },
        () => patch({ step: 'loadError' }),
      ),
    handleLocalAllow: () =>
      run(
        async () => {
          const { outcome, preview, added } = await approveAndConnectLocal(flowInput());
          recordInstalled({ detail: outcome.detail, preview, added });
          if (outcome.serverId) patch({ serverId: outcome.serverId });
          if (outcome.kind === 'deferredToSettings') return closeForSettingsEnable();
          if (outcome.kind === 'denied')
            return patch({ deniedReason: outcome.reason, step: 'localDenied' });
          if (outcome.kind === 'failed')
            return patch({ inlineError: t('connect.form.errors.unreachable') });
          finishConnected(
            'success',
            outcome.serverId ? undefined : t('connect.addedToast', { name: title }),
          );
        },
        () => patch({ inlineError: t('connect.form.errors.generic') }),
      ),
  };
}
