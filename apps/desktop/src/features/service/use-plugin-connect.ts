import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PluginDetail, PluginInstallPreview } from '@atd/agent-contracts';
import { showToast } from '../../components/toast-store';
import { serviceApi } from './extension-writes';
import type { PluginConnectRequest } from './plugin-connect-bus';
import {
  approveAndConnectLocal,
  completeManualOAuth,
  ensurePluginInstalled,
  humanizeFormError,
  prepareOAuthServer,
  saveAndProbeForm,
  validateConnectForm,
  watchBrowserAuth,
} from './plugin-connect-flows';
import {
  checkLocalPrerequisites,
  initialConnectState,
  invalidatePluginQueries,
  loadConnectSession,
  type ApprovalDenialReason,
  type ConnectState,
  type ConnectStep,
  type PrerequisiteCheckItem,
} from './plugin-connect-ops';
import { settingDraft } from './plugin-settings-draft';
import { pickMarketplaceText, useMarketplaceCatalog } from './use-marketplace-catalog';

export type { ApprovalDenialReason, ConnectStep, PrerequisiteCheckItem };

const SUCCESS_CLOSE_MS = 800;

/**
 * React state machine for the one-step Add & Connect dialog (`App / Add and connect sheet · Rhea`).
 * Orchestrates `oauth`, `form`, `local`, and `instant` flows over `plugin-connect-ops.ts` and
 * `plugin-connect-flows.ts`, owning dialog state, browser-auth watching, and auto-close timing.
 */
export function usePluginConnect(request: PluginConnectRequest, onClose: () => void) {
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
  const initializedRef = useRef(false);
  const latestRef = useRef({ onClose, request, state, entry, title: '', language, t });
  const patch = (update: Partial<ConnectState> | ((prev: ConnectState) => ConnectState)) => {
    if (aliveRef.current)
      setState((prev) => (typeof update === 'function' ? update(prev) : { ...prev, ...update }));
  };

  const title = entry
    ? pickMarketplaceText(entry.title, language)
    : state.detail?.plugin.displayName || state.detail?.plugin.name || request.pluginId;
  const tagline = entry
    ? pickMarketplaceText(entry.tagline, language)
    : state.detail?.plugin.description || '';
  const summary = entry ? pickMarketplaceText(entry.summary, language) : tagline;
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

  const finishConnected = (nextStep: 'success' | 'tenantSuccess', toastText?: string) => {
    void invalidatePluginQueries();
    const { title: currentTitle, t: translate } = latestRef.current;
    showToast({
      kind: 'info',
      text: toastText ?? translate('connect.connectedToast', { name: currentTitle }),
    });
    patch({ step: nextStep, busy: false, inlineError: '' });
  };

  useEffect(() => {
    if (initializedRef.current) return;
    if (!entry && catalog.loading && (request.mode ?? 'add') === 'add') return;
    initializedRef.current = true;
    let active = true;
    let settled = false;
    void loadConnectSession(request, entry, language).then(
      (loaded) => {
        settled = true;
        if (!active) return;
        patch({
          ...loaded,
          draft: settingDraft(loaded.fields, (key) => loaded.storedSettings?.values[key]?.value),
          issues: {},
          cleared: new Set(),
        });
      },
      () => {
        settled = true;
        if (active) patch({ step: 'loadError' });
      },
    );
    return () => {
      active = false;
      if (!settled) initializedRef.current = false;
    };
  }, [catalog.loading, entry, initTick, language, request]);

  useEffect(() => {
    if (state.step !== 'success' && state.step !== 'tenantSuccess') return;
    const timer = window.setTimeout(() => {
      notifyConnected();
      latestRef.current.onClose();
    }, SUCCESS_CLOSE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [state.step]);

  useEffect(() => {
    if ((state.step !== 'browser' && state.step !== 'tenantBrowser') || !state.serverId) return;
    const targetSuccess = state.step === 'tenantBrowser' ? 'tenantSuccess' : 'success';
    return watchBrowserAuth(state.serverId, {
      onReady: () => finishConnected(targetSuccess),
      onRetry: () => patch({ step: 'retry' }),
    });
  }, [state.serverId, state.step]);

  const run = async (action: () => Promise<void>) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    patch({ busy: true, inlineError: '' });
    try {
      await action();
    } finally {
      inFlightRef.current = false;
      patch({ busy: false });
    }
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
    };
  };

  const recordInstalled = (res: {
    detail: PluginDetail | null;
    preview: PluginInstallPreview | null;
    added: boolean;
  }) =>
    patch({
      detail: res.detail,
      preview: res.preview,
      installed: true,
      ...(res.added ? { addedInSession: true } : {}),
    });

  const beginAuth = async (origin: 'oauth' | 'tenant', target: string) => {
    patch({ authOrigin: origin, serverId: target });
    const auth = await serviceApi().mcpAuthStart(target);
    patch({ authUrl: auth.authorizationUrl, authMode: auth.mode });
    if (auth.authenticated) {
      await serviceApi().mcpConnect(target);
      finishConnected(origin === 'tenant' ? 'tenantSuccess' : 'success');
      return;
    }
    patch({ busy: false, step: origin === 'tenant' ? 'tenantBrowser' : 'browser' });
  };

  const startExistingAuth = (origin: 'oauth' | 'tenant') =>
    run(async () => {
      if (!state.serverId) return patch({ step: 'loadError' });
      try {
        await beginAuth(origin, state.serverId);
      } catch {
        patch({ step: 'retry' });
      }
    });

  const handleFormSubmit = (formId: string) => {
    const { fields, draft, cleared, storedSettings } = state;
    const checked = validateConnectForm(fields, draft, cleared, storedSettings);
    patch({ issues: checked.issues, inlineError: '' });
    if (checked.firstIssueKey) {
      document.getElementById(`${formId}-${checked.firstIssueKey}`)?.focus();
      return;
    }
    void run(async () => {
      try {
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
        if (outcome.kind === 'ready') finishConnected('success');
        else if (outcome.kind === 'tenantLogin')
          patch({ authOrigin: 'tenant', step: 'tenantLogin' });
        else if (outcome.kind === 'localReady') patch({ step: 'localReady' });
        else {
          patch({ inlineError: outcome.message });
          if (fields[0]) document.getElementById(`${formId}-${fields[0].key}`)?.focus();
        }
      } catch (error) {
        patch({ inlineError: humanizeFormError(error, fields, t) });
      }
    });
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
      patch((prev) => {
        const { [key]: _dropped, ...issues } = prev.issues;
        return { ...prev, inlineError: '', draft: { ...prev.draft, [key]: value }, issues };
      }),
    toggleSecretClear: (key: string) =>
      patch((prev) => {
        const cleared = new Set(prev.cleared);
        if (!cleared.delete(key)) cleared.add(key);
        return { ...prev, inlineError: '', cleared, draft: { ...prev.draft, [key]: '' } };
      }),
    backToForm: () => patch({ inlineError: '', step: 'form' }),
    retryLoad: () => {
      initializedRef.current = false;
      patch({ step: 'loading', inlineError: '' });
      setInitTick((n) => n + 1);
    },
    handleInstantAdd: () =>
      run(async () => {
        try {
          recordInstalled(await ensurePluginInstalled({ ...flowInput(), enable: true }));
          finishConnected('success', t('connect.addedToast', { name: title }));
        } catch {
          patch({ inlineError: t('connect.loadError.description') });
        }
      }),
    handleOAuthPrimary: () =>
      run(async () => {
        let nowInstalled = state.installed;
        try {
          const res = await prepareOAuthServer(flowInput());
          nowInstalled = true;
          recordInstalled(res);
          if (!res.serverId)
            return finishConnected('success', t('connect.addedToast', { name: title }));
          await beginAuth('oauth', res.serverId);
        } catch {
          patch(
            nowInstalled ? { step: 'retry' } : { inlineError: t('connect.loadError.description') },
          );
        }
      }),
    handleOAuthSkip: () =>
      run(async () => {
        try {
          await ensurePluginInstalled({ ...flowInput(), enable: true });
          showToast({
            kind: 'info',
            text: t(
              entry?.authOptional ? 'connect.addedToast' : 'connect.addedWithoutSignInToast',
              {
                name: title,
              },
            ),
          });
          if (entry?.authOptional) notifyConnected();
          onClose();
        } catch {
          patch({ inlineError: t('connect.loadError.description') });
        }
      }),
    handleRetryAuth: () => startExistingAuth(state.authOrigin),
    handleTenantLogin: () => startExistingAuth('tenant'),
    handleManualAuthComplete: (input: string) =>
      run(async () => {
        if (!state.serverId || !input.trim()) return;
        try {
          if (await completeManualOAuth(state.serverId, input))
            finishConnected(state.authOrigin === 'tenant' ? 'tenantSuccess' : 'success');
          else patch({ step: 'retry' });
        } catch {
          patch({ step: 'retry' });
        }
      }),
    handleFormSubmit,
    handleRecheckPrereqs: () =>
      run(async () => {
        patch({ step: 'localCheck' });
        try {
          const checked = await checkLocalPrerequisites(entry, state.preview, language);
          patch({ prereqs: checked.items, step: checked.allReady ? 'localReady' : 'localMissing' });
        } catch {
          patch({ step: 'loadError' });
        }
      }),
    handleLocalAllow: () =>
      run(async () => {
        try {
          const { outcome, preview, added } = await approveAndConnectLocal(flowInput());
          recordInstalled({ detail: outcome.detail, preview, added });
          if (outcome.serverId) patch({ serverId: outcome.serverId });
          if (outcome.kind === 'denied')
            return patch({ deniedReason: outcome.reason, step: 'localDenied' });
          if (outcome.kind === 'failed')
            return patch({ inlineError: t('connect.form.errors.unreachable') });
          finishConnected(
            'success',
            outcome.serverId ? undefined : t('connect.addedToast', { name: title }),
          );
        } catch {
          patch({ inlineError: t('connect.form.errors.generic') });
        }
      }),
  };
}
