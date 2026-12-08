import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  MarketplaceCatalogEntry,
  PluginDetail,
  PluginInstallPreview,
} from '@atd/agent-contracts';
import {
  approveAndConnectLocal,
  ensurePluginInstalled,
  installReviewedPlugin,
  prepareOAuthServer,
  ReviewRequiredError,
  saveAndProbeForm,
} from './plugin-connect-flows';
import { loadConnectSession } from './plugin-connect-session';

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

function makePreview(overrides?: {
  runtime?: boolean;
  capabilities?: boolean;
  hooks?: boolean;
}): PluginInstallPreview {
  const hash = 'a'.repeat(64);
  const emptyDiff = {
    capabilities: { added: [], removed: [] },
    hosts: { added: [], removed: [] },
    hooks: { added: [], removed: [] },
    executables: { added: [], removed: [] },
    kinds: { added: [], removed: [] },
  };
  return {
    previewId: 'prev-1',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    source: { kind: 'catalog', id: 'acme' },
    resolved: { version: '1.0.0', integrity: 'sha512-x' },
    revision: 'b'.repeat(32),
    plugin: {
      format: 'agent-plugins',
      manifest: { name: 'acme', version: '1.0.0', description: 'Acme' },
      components: [],
      userConfig: [],
      diagnostics: [],
      atd: {
        engines: { atd: '^1.1.0' },
        ...(overrides?.runtime
          ? { runtime: { entry: 'runtime/index.mjs', activation: [], resident: false } }
          : {}),
        permissions: {
          capabilities: overrides?.capabilities
            ? [{ op: 'selection.read', purpose: 'Read selection' }]
            : [],
          hooks: overrides?.hooks
            ? [{ event: 'tool.before', mode: 'observe', priority: 0, volatile: false }]
            : [],
        },
        locales: {},
      },
    },
    fingerprint: { permissionsHash: hash, executables: [], content: {} },
    review: {
      stdio: [],
      urls: [],
      scripts: [],
      capabilities: overrides?.capabilities
        ? [{ op: 'selection.read', purpose: 'Read selection' }]
        : [],
      hooks: overrides?.hooks
        ? [{ event: 'tool.before', mode: 'observe', priority: 0, volatile: false }]
        : [],
      netHosts: [],
      anyHost: false,
      executables: [],
    },
    permissions: {
      hash,
      diff: emptyDiff,
      needsReview: Boolean(overrides?.runtime || overrides?.capabilities || overrides?.hooks),
    },
    engine: { required: '^1.1.0', compatible: true },
  };
}

function makeDetail(enabled = false): PluginDetail {
  return {
    plugin: {
      id: 'acme',
      origin: 'installed',
      name: 'acme',
      displayName: 'Acme',
      version: '1.0.0',
      description: 'Acme',
      enabled,
      enableable: true,
      toggleable: true,
      removable: true,
      updatable: true,
      needsConfig: false,
      source: { kind: 'catalog', id: 'acme' },
      counts: {
        skill: 0,
        agent: 0,
        command: 0,
        mcp: 1,
        instruction: 0,
        rule: 0,
        theme: 0,
        tool: 0,
        hook: 0,
        view: 0,
        surface: 0,
        automation: 0,
        preset: 0,
        trigger: 0,
        statusItem: 0,
        memory: 0,
      },
      diagnostics: [],
    },
    items: [],
    userConfig: [],
    config: {},
  };
}

function makeEntry(layer: 1 | 2 | 3 | 4): MarketplaceCatalogEntry {
  return {
    id: 'acme',
    version: '1.0.0',
    updated: '2026-12-08',
    tarball: '/plugins/acme.tgz',
    integrity: 'sha512-x',
    bytes: 100,
    engines: { atd: '^1.1.0' },
    layer,
    category: 'developer',
    title: { en: 'Acme', zh: 'Acme' },
    tagline: { en: 'Tag', zh: 'Tag' },
    summary: { en: 'Sum', zh: 'Sum' },
    icon: null,
    setupKind: 'form',
    featured: false,
    installed: false,
    enabled: false,
    needsConfig: false,
    mcpServerIds: ['plugin:acme:api'],
    connectionState: 'none',
  };
}

describe('plugin-connect-flows security & retry invariants', () => {
  afterEach(() => {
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

  it('installReviewedPlugin installs disabled and opens Settings via openItem (never agent.openLink)', async () => {
    const openItem = vi.fn().mockResolvedValue(undefined);
    const openLink = vi.fn().mockRejectedValue(new Error('Only web links can be opened.'));
    Object.defineProperty(window, 'desktop', {
      configurable: true,
      value: { settings: { openItem }, agent: { openLink } },
    });
    mockService.installPlugin.mockResolvedValue(makeDetail(false));

    const detail = await installReviewedPlugin('acme', makePreview({ runtime: true }));
    expect(detail.plugin.enabled).toBe(false);
    expect(mockService.installPlugin).toHaveBeenCalledWith('prev-1');
    expect(openItem).toHaveBeenCalledWith({ section: 'extensions', plugin: 'acme' });
    expect(openLink).not.toHaveBeenCalled();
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
