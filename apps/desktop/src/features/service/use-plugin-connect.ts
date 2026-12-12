import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PluginDetail, PluginInstallPreview } from '@atd/agent-contracts';
import { showToast } from '../../components/toast-store';
import { messageOf } from '../../lib/errors';
import { useConnectSessionLoader, useConnectStepWatchers } from './plugin-connect-auth-watch';
import {
  approveAndConnectLocal,
  completeManualOAuth,
  ensurePluginInstalled,
  formatConnectToast,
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
  cancelBrowserWaitState,
  initialConnectState,
  installedConnectPatch,
  invalidatePluginQueries,
  loadedConnectPatch,
  resolveConnectCopy,
  resolveServerId,
  toggleConnectSecretClear,
  type ApprovalDenialReason,
  type ConnectState,
  type ConnectStep,
  type PluginConnectTarget,
  type PrerequisiteCheckItem,
} from './plugin-connect-ops';
import { checkLocalPrerequisites } from './plugin-connect-session';
import { useMarketplaceCatalog } from './use-marketplace-catalog';

export type { ApprovalDenialReason, ConnectStep, PrerequisiteCheckItem };

const STAY_ON_PAGE = () => undefined;

/**
 * In-page React state machine for the unified plugin connection/setup card on
 * `ExtensionPluginPage`. Orchestrates `instant`, `oauth`, `form`, `local`, and `review` flows over
 * `plugin-connect-ops.ts` and `plugin-connect-flows.ts`, transitioning smoothly in place without
 * modal dismissal or route jumps.
 */
export function usePluginConnect(
  request: PluginConnectTarget,
  options: {
    onInstalled?: (detail: PluginDetail) => void;
    onConnected?: () => void;
    onDeferredToSettings?: () => void;
  } = {},
) {
  const { t, i18n } = useTranslation('plugins');
  const language = i18n.resolvedLanguage ?? i18n.language;
  const catalog = useMarketplaceCatalog();
  const entry = useMemo(
    () => catalog.plugins.find((item) => item.id === request.pluginId) ?? null,
    [catalog.plugins, request.pluginId],
  );
  const [state, setState] = useState<ConnectState>(() =>
    initialConnectState(request, entry, language),
  );
  const [initTick, setInitTick] = useState(0);
  const aliveRef = useRef(true);
  const inFlightRef = useRef(false);
  const initializedRef = useRef(state.step !== 'loading');
  const installedSyncRef = useRef(state.installed);
  const forceReauthStartedRef = useRef(false);
  const latestRef = useRef({ request, options, state, entry, title: '', language, t });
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
    latestRef.current = { request, options, state, entry, title, language, t };
  });

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const deferToPageEnable = () => {
    const { title: currentTitle, t: translate, options: currentOptions } = latestRef.current;
    showToast({
      kind: 'info',
      text: translate('connect.review.installedToast', { name: currentTitle }),
    });
    currentOptions.onDeferredToSettings?.();
  };

  const finishConnected = async (
    nextStep: 'success' | 'tenantSuccess',
    toast: 'connected' | 'added' | 'saved' = 'connected',
  ) => {
    await invalidatePluginQueries().catch(() => undefined);
    const { title: currentTitle, t: translate, options: currentOptions } = latestRef.current;
    showToast({ kind: 'info', text: formatConnectToast(translate, currentTitle, toast) });
    if (!aliveRef.current) return;
    currentOptions.onConnected?.();
    patch({ step: nextStep, busy: false, inlineError: '' });
  };

  const previewLoading = useConnectSessionLoader({
    initializedRef,
    request,
    entry,
    catalogLoading: catalog.loading,
    installed: state.installed,
    hasPreview: state.preview !== null,
    language,
    initTick,
    onLoaded: (loaded) => {
      installedSyncRef.current = loaded.installed;
      const next = loadedConnectPatch(loaded);
      if (!request.forceReauth || loaded.step !== 'account' || forceReauthStartedRef.current) {
        return patch(next);
      }
      const target = loaded.serverId;
      if (!target) return patch({ ...next, step: 'loadError' });
      forceReauthStartedRef.current = true;
      patch({ ...next, step: 'loading' });
      void run(
        () => beginAuth('oauth', target, true),
        (error) => patch({ step: 'account', inlineError: messageOf(error) }),
      );
    },
    onPreview: (preview) =>
      patch((prev) => (prev.preview || prev.installed ? prev : { ...prev, preview })),
    onError: () => patch({ step: 'loadError' }),
  });

  useConnectStepWatchers(state.step, state.serverId, {
    onAuthReady: (target) => void finishConnected(target),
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
    if (res.detail) latestRef.current.options.onInstalled?.(res.detail);
    patch(installedConnectPatch(res));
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
      onOpenPlugin: STAY_ON_PAGE,
    };
  };

  const beginAuth = async (origin: 'oauth' | 'tenant', target: string, force = false) => {
    patch({ authOrigin: origin, serverId: target });
    const auth = await startMcpBrowserAuth(target, force ? { force: true } : undefined);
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
        await beginAuth(origin, target, request.forceReauth === true);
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
        if (outcome.kind === 'deferredToSettings') return deferToPageEnable();
        if (outcome.kind === 'ready') {
          const toast = outcome.serverId ? 'connected' : added ? 'added' : 'saved';
          return finishConnected('success', toast);
        } else if (outcome.kind === 'tenantLogin')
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

  const setLoadError = () => patch({ inlineError: t('connect.loadError.description') });

  return {
    ...state,
    entry,
    title,
    tagline,
    summary,
    usesBundledRuntime,
    previewLoading,
    setField: (key: string, value: string | boolean) =>
      patch((prev) => applyConnectField(prev, key, value)),
    toggleSecretClear: (key: string) => patch((prev) => toggleConnectSecretClear(prev, key)),
    backToForm: () => patch({ inlineError: '', step: 'form' }),
    cancelBrowserWait: () => patch(cancelBrowserWaitState),
    retryLoad: () => {
      initializedRef.current = false;
      forceReauthStartedRef.current = false;
      patch({ step: 'loading', inlineError: '' });
      setInitTick((n) => n + 1);
    },
    handleReviewInstall: () =>
      run(async () => {
        if (!state.preview) return patch({ step: 'loadError' });
        const detail = await installReviewedPlugin(request.pluginId, state.preview, STAY_ON_PAGE);
        recordInstalled({ detail, preview: null, added: true });
        deferToPageEnable();
      }, setLoadError),
    handleInstantAdd: () =>
      run(async () => {
        recordInstalled(await ensurePluginInstalled({ ...flowInput(), enable: true }));
        await finishConnected('success', 'added');
      }, setLoadError),
    handleOAuthPrimary: () =>
      run(
        async () => {
          const res = await prepareOAuthServer(flowInput());
          recordInstalled(res);
          if (!res.serverId) return finishConnected('success', 'added');
          await beginAuth('oauth', res.serverId, request.forceReauth === true);
        },
        () =>
          patch(
            installedSyncRef.current
              ? { step: 'retry' }
              : { inlineError: t('connect.loadError.description') },
          ),
      ),
    handleOAuthSkip: () => {
      if (!entry?.authOptional) return Promise.resolve();
      return run(async () => {
        recordInstalled(await ensurePluginInstalled({ ...flowInput(), enable: true }));
        await finishConnected('success', 'added');
      }, setLoadError);
    },
    handleRetryAuth: () => startExistingAuth(state.authOrigin),
    handleTenantLogin: () => startExistingAuth('tenant'),
    handleManualAuthComplete: (input: string) =>
      run(
        async () => {
          if (!state.serverId || !input.trim()) return;
          if (await completeManualOAuth(state.serverId, input))
            return finishConnected(state.authOrigin === 'tenant' ? 'tenantSuccess' : 'success');
          else patch({ step: 'retry' });
        },
        () => patch({ step: 'retry' }),
      ),
    handleFormSubmit,
    handleRecheckPrereqs: () =>
      run(
        async () => {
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
          if (outcome.kind === 'deferredToSettings') return deferToPageEnable();
          if (outcome.kind === 'denied')
            return patch({ deniedReason: outcome.reason, step: 'localDenied' });
          if (outcome.kind === 'failed')
            return patch({ inlineError: t('connect.form.errors.unreachable') });
          await finishConnected('success', outcome.serverId ? 'connected' : 'added');
        },
        () => patch({ inlineError: t('connect.form.errors.generic') }),
      ),
  };
}
