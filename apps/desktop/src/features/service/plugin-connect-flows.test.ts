import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  MarketplaceCatalogEntry,
  PluginDetail,
  PluginInstallPreview,
} from '@atd/agent-contracts';
import {
  approveAndConnectLocal,
  ensurePluginInstalled,
  needsFullPermissionReview,
  saveAndProbeForm,
} from './plugin-connect-flows';

const mockService = {
  previewPlugin: vi.fn(),
  installPlugin: vi.fn(),
  setPluginSettings: vi.fn(),
  setPluginEnabled: vi.fn(),
  mcpStatus: vi.fn(),
  mcpRequestApproval: vi.fn(),
  mcpConnect: vi.fn(),
  mcpServers: vi.fn(),
};

vi.mock('./extension-writes', () => ({
  serviceApi: () => mockService,
}));

vi.mock('./plugin-connect-ops', () => ({
  invalidatePluginQueries: () => Promise.resolve(),
  readMcpRow: vi.fn().mockResolvedValue({ serverId: 'plugin:acme:api', approval: 'notRequired' }),
  resolveServerId: vi.fn().mockResolvedValue('plugin:acme:api'),
}));

function makePreview(overrides?: {
  runtime?: boolean;
  capabilities?: boolean;
  hooks?: boolean;
}): PluginInstallPreview {
  const hash = 'a'.repeat(64);
  return {
    previewId: 'prev-1',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    source: { kind: 'catalog', id: 'acme' },
    resolved: { kind: 'catalog', id: 'acme', version: '1.0.0', integrity: 'sha512-x' },
    plugin: {
      format: 'atd',
      manifest: { name: 'acme', version: '1.0.0', description: 'Acme' },
      components: [],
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
        shortcuts: [],
      },
    },
    review: {
      runtime: overrides?.runtime
        ? { entry: 'runtime/index.mjs', activation: [], resident: false }
        : null,
      counts: [],
      stdio: [],
      scripts: [],
      capabilities: overrides?.capabilities
        ? [{ op: 'selection.read', tier: 'grant', purpose: 'Read selection', hosts: [] }]
        : [],
      hooks: overrides?.hooks ? [{ event: 'tool.before', mode: 'observe' }] : [],
      netHosts: [],
      anyHost: false,
      executables: [],
    },
    permissions: {
      hash,
      diff: {
        kind: 'first',
        runtimeAdded: false,
        runtimeRemoved: false,
        addedCapabilities: [],
        removedCapabilities: [],
        addedHosts: [],
        removedHosts: [],
        addedHooks: [],
        removedHooks: [],
        addedStdio: [],
        removedStdio: [],
        addedScripts: [],
        removedScripts: [],
        addedExecutables: [],
        removedExecutables: [],
      },
      needsReview: Boolean(overrides?.runtime || overrides?.capabilities || overrides?.hooks),
    },
    engine: { required: '^1.1.0', compatible: true },
  } as unknown as PluginInstallPreview;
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
  });

  it('routes non-L1 and permissioned plugins to full review and never bypasses fastEnable', async () => {
    expect(needsFullPermissionReview('add', false, makeEntry(4), null)).toBe(true);
    expect(needsFullPermissionReview('add', false, makeEntry(2), null)).toBe(true);
    expect(
      needsFullPermissionReview('add', false, makeEntry(1), makePreview({ runtime: true })),
    ).toBe(true);
    expect(
      needsFullPermissionReview('add', false, makeEntry(1), makePreview({ capabilities: true })),
    ).toBe(true);
    expect(needsFullPermissionReview('add', false, makeEntry(1), makePreview())).toBe(false);
    expect(needsFullPermissionReview('config', true, makeEntry(2), null)).toBe(false);

    mockService.installPlugin.mockResolvedValue(makeDetail(false));
    const onInstalled = vi.fn();
    const res = await ensurePluginInstalled({
      pluginId: 'acme',
      installed: false,
      detail: null,
      preview: makePreview({ runtime: true, hooks: true }),
      enable: true,
      onInstalled,
    });
    expect(mockService.installPlugin).toHaveBeenCalledWith('prev-1', undefined);
    expect(mockService.setPluginEnabled).not.toHaveBeenCalled();
    expect(onInstalled).toHaveBeenCalledTimes(1);
    expect(res.added).toBe(true);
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
