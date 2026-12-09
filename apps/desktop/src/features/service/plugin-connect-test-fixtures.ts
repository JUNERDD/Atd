import type {
  MarketplaceCatalogEntry,
  PluginDetail,
  PluginInstallPreview,
} from '@atd/agent-contracts';
import type { ExtensionMcpRow } from './extension-rows';

export const EMPTY_PERMISSIONS_ASK = {
  pluginId: 'acme',
  pluginName: 'Acme',
  permissionsHash: 'a'.repeat(64),
  groups: [],
  ask: { modules: [], resident: false, hooks: false },
};

export function makePreview(overrides?: {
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

export function makeDetail(enabled = false): PluginDetail {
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

export function makeEntry(layer: 1 | 2 | 3 | 4): MarketplaceCatalogEntry {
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

export function makeMcpRow(overrides: Partial<ExtensionMcpRow> = {}): ExtensionMcpRow {
  return {
    pluginId: 'acme',
    readOnly: true,
    serverId: 'acme:api',
    configRevision: 1,
    state: 'ready',
    lastError: '',
    disabled: false,
    approval: 'notRequired',
    toolCount: 2,
    resourceCount: 0,
    promptCount: 0,
    endpoint: 'https://mcp.acme.dev/mcp',
    oauthSignedIn: true,
    ...overrides,
  };
}
