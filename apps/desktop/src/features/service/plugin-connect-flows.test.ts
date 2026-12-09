import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginDetail, PluginInstallPreview } from '@atd/agent-contracts';
import {
  approveAndConnectLocal,
  ensurePluginInstalled,
  installReviewedPlugin,
  prepareOAuthServer,
  ReviewRequiredError,
  saveAndProbeForm,
} from './plugin-connect-flows';
import { loadConnectSession } from './plugin-connect-session';
import {
  EMPTY_PERMISSIONS_ASK,
  makeDetail,
  makeEntry,
  makePreview,
} from './plugin-connect-test-fixtures';
import { clearCatalogPreviewCache } from './plugin-preview-cache';

const mockService = {
  plugin: vi.fn(),
  previewPlugin: vi.fn(),
  installPlugin: vi.fn(),
  setPluginSettings: vi.fn(),
  setPluginEnabled: vi.fn(),
  mcpStatus: vi.fn(),
  mcpRequestApproval: vi.fn(),
  mcpConnect: vi.fn(),
  mcpServers: vi.fn(),
  checkPluginPrerequisites: vi.fn(),
};

const mockReadPluginPermissions = vi.fn();

vi.mock('./use-plugin-consents', () => ({
  readPluginPermissions: (...args: unknown[]) => mockReadPluginPermissions(...args),
}));

vi.mock('./extension-writes', () => ({
  serviceApi: () => mockService,
}));

vi.mock('./plugin-connect-ops', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./plugin-connect-ops')>();
  return {
    ...actual,
    invalidatePluginQueries: () => Promise.resolve(),
    readMcpRow: vi.fn().mockResolvedValue({ serverId: 'plugin:acme:api', approval: 'notRequired' }),
    resolveServerId: vi.fn().mockResolvedValue('plugin:acme:api'),
  };
});

describe('plugin-connect-flows security & retry invariants', () => {
  afterEach(() => {
    clearCatalogPreviewCache();
    vi.clearAllMocks();
    Reflect.deleteProperty(window, 'desktop');
  });

  it('refuses unreviewed runtime/permission installs across all flows with ReviewRequiredError', async () => {
    const runtimePreview = makePreview({ runtime: true, hooks: true });
    mockService.previewPlugin.mockResolvedValue(runtimePreview);

    await expect(
      ensurePluginInstalled({
        pluginId: 'acme',
        installed: false,
        detail: null,
        preview: null,
        enable: true,
      }),
    ).rejects.toBeInstanceOf(ReviewRequiredError);

    await expect(
      prepareOAuthServer({
        pluginId: 'acme',
        installed: false,
        detail: null,
        preview: null,
        serverId: null,
        entry: makeEntry(1),
      }),
    ).rejects.toBeInstanceOf(ReviewRequiredError);

    await expect(
      approveAndConnectLocal({
        pluginId: 'acme',
        installed: false,
        detail: null,
        preview: null,
        serverId: null,
        entry: makeEntry(1),
      }),
    ).rejects.toBeInstanceOf(ReviewRequiredError);

    expect(mockService.installPlugin).not.toHaveBeenCalled();
    expect(mockService.setPluginEnabled).not.toHaveBeenCalled();
  });

  it('lands loadConnectSession on review for uninstalled L2-L4 or null-entry bundles in any mode', async () => {
    const capPreview = makePreview({ capabilities: true });
    mockService.plugin.mockRejectedValue(new Error('not installed'));
    mockService.previewPlugin.mockResolvedValue(capPreview);

    const fromMissingEntry = await loadConnectSession(
      { pluginId: 'acme', mode: 'auth' },
      null,
      'en',
    );
    expect(fromMissingEntry.step).toBe('review');
    expect(fromMissingEntry.preview).toEqual(capPreview);

    const fromL4Entry = await loadConnectSession(
      { pluginId: 'acme', mode: 'add' },
      makeEntry(4),
      'en',
    );
    expect(fromL4Entry.step).toBe('review');
  });

  it('installReviewedPlugin uses in-window onOpenPlugin when provided and openItem in Task Panel', async () => {
    const openItem = vi.fn().mockResolvedValue(undefined);
    const openLink = vi.fn().mockRejectedValue(new Error('Only web links can be opened.'));
    const inWindowOpen = vi.fn();
    Object.defineProperty(window, 'desktop', {
      configurable: true,
      value: { settings: { openItem }, agent: { openLink } },
    });
    mockService.installPlugin.mockResolvedValue(makeDetail(false));

    const fromSettings = await installReviewedPlugin(
      'acme',
      makePreview({ runtime: true }),
      inWindowOpen,
    );
    expect(fromSettings.plugin.enabled).toBe(false);
    expect(inWindowOpen).toHaveBeenCalledWith('acme');
    expect(openItem).not.toHaveBeenCalled();

    await installReviewedPlugin('acme', makePreview({ runtime: true }));
    expect(openItem).toHaveBeenCalledWith({ section: 'extensions', plugin: 'acme' });
    expect(openLink).not.toHaveBeenCalled();
  });

  it('defers enabling installed-disabled plugins with pending consent to Settings instead of bypassing consent', async () => {
    const inWindowOpen = vi.fn();
    const disabledDetail = makeDetail(false);
    mockService.setPluginSettings.mockResolvedValue(disabledDetail);
    mockService.plugin.mockResolvedValue(disabledDetail);
    mockReadPluginPermissions.mockResolvedValue({
      ...EMPTY_PERMISSIONS_ASK,
      ask: { modules: ['net'], resident: false, hooks: true },
    });
    const t = ((key: string) => key) as never;

    const formRes = await saveAndProbeForm({
      pluginId: 'acme',
      installed: true,
      detail: disabledDetail,
      preview: null,
      serverId: null,
      entry: makeEntry(2),
      values: { token: 'x' },
      fields: [],
      t,
      onOpenPlugin: inWindowOpen,
    });
    expect(formRes.outcome.kind).toBe('deferredToSettings');
    expect(mockService.setPluginEnabled).not.toHaveBeenCalled();
    expect(inWindowOpen).toHaveBeenCalledWith('acme');

    const localRes = await approveAndConnectLocal({
      pluginId: 'acme',
      installed: true,
      detail: disabledDetail,
      preview: null,
      serverId: null,
      entry: makeEntry(4),
      onOpenPlugin: inWindowOpen,
    });
    expect(localRes.outcome.kind).toBe('deferredToSettings');
    expect(mockService.setPluginEnabled).not.toHaveBeenCalled();
  });

  it('records installed state before post-install throws so retry never reuses consumed previewId', async () => {
    const installedDetail = makeDetail(true);
    mockService.installPlugin.mockResolvedValue(installedDetail);
    mockService.setPluginSettings.mockRejectedValueOnce(new Error('network blip'));

    let installed = false;
    let preview: PluginInstallPreview | null = makePreview();
    let detail: PluginDetail | null = null;
    const onInstalled = (next: PluginDetail) => {
      installed = true;
      detail = next;
      preview = null;
    };
    const t = ((key: string) => key) as never;

    await expect(
      saveAndProbeForm({
        pluginId: 'acme',
        installed,
        detail,
        preview,
        serverId: null,
        entry: makeEntry(1),
        values: { apiKey: 'secret' },
        fields: [],
        t,
        onInstalled,
      }),
    ).rejects.toThrow('network blip');

    expect(installed).toBe(true);
    expect(preview).toBeNull();
    expect(mockService.installPlugin).toHaveBeenCalledTimes(1);

    mockService.setPluginSettings.mockResolvedValueOnce(installedDetail);
    mockService.mcpConnect.mockResolvedValueOnce(undefined);
    const retry = await saveAndProbeForm({
      pluginId: 'acme',
      installed,
      detail,
      preview,
      serverId: null,
      entry: makeEntry(1),
      values: { apiKey: 'secret' },
      fields: [],
      t,
      onInstalled,
    });
    expect(mockService.installPlugin).toHaveBeenCalledTimes(1);
    expect(retry.outcome.kind).toBe('ready');
  });

  it('skips mcpRequestApproval for approval-free loopback local servers and records install on connect failure', async () => {
    mockReadPluginPermissions.mockResolvedValue(EMPTY_PERMISSIONS_ASK);
    mockService.installPlugin.mockResolvedValue(makeDetail(false));
    mockService.setPluginEnabled.mockResolvedValue(makeDetail(true));
    mockService.mcpConnect.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const onInstalled = vi.fn();
    const res = await approveAndConnectLocal({
      pluginId: 'acme',
      installed: false,
      detail: null,
      preview: makePreview(),
      serverId: null,
      entry: makeEntry(1),
      onInstalled,
    });
    expect(onInstalled).toHaveBeenCalledTimes(1);
    expect(mockService.mcpRequestApproval).not.toHaveBeenCalled();
    expect(res.outcome.kind).toBe('failed');
  });
});
