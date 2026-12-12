import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MarketplaceCatalogEntry, McpAuthRequiredDetails } from '@atd/agent-contracts';
import type { DesktopBridge } from '../../../client/contract';
import { bridgeKeys } from '../../../lib/bridge-cache';
import { queryClient } from '../../../lib/query-client';
import { MARKETPLACE_CATALOG_KEY } from '../../service/use-marketplace-catalog';
import { serviceListKeys, type ServiceMcpState } from '../../service/use-service';
import type { ViewBlock } from './adapter';
import { baseRun, toolBlock } from './fixtures';
import { McpAuthBanners } from './mcp-auth-banner';
import { structuredDetails } from './tool-copy';
import { TaskTurnsContext, type TaskTurns } from './turn-context';
import { mcpAuthRequiredIn } from './use-mcp-auth-banner';

function makeAuthStep(id: string, details: McpAuthRequiredDetails): ViewBlock {
  const source = toolBlock({
    id: `tool:${id}`,
    callId: id,
    name: 'linear:list_issues',
    status: 'failed',
    output: 'Authentication required',
    details: { diff: '', truncated: false, fullOutputPath: '', data: details },
  });
  return {
    id: source.id,
    runId: source.runId,
    timestamp: source.timestamp,
    role: 'tool',
    text: '',
    streaming: false,
    status: source.status,
    tool: null,
    approvalPending: false,
    requestKind: null,
    source,
  };
}

function makeCatalogEntry(
  overrides: Partial<MarketplaceCatalogEntry> & { id: string },
): MarketplaceCatalogEntry {
  return {
    version: '1.0.0',
    updated: '2026-12-07',
    tarball: `https://atd.best/plugins/${overrides.id}.tgz`,
    integrity: 'sha256-test',
    bytes: 1024,
    engines: { atd: '^1.1.0' },
    layer: 1,
    category: 'productivity',
    title: { en: overrides.id, zh: overrides.id },
    tagline: { en: 'Tagline', zh: '简介' },
    summary: { en: 'Summary', zh: '详情' },
    icon: null,
    setupKind: 'oauth',
    featured: false,
    installed: true,
    enabled: true,
    needsConfig: false,
    mcpServerIds: [`${overrides.id}:mcp`],
    connectionState: 'auth_required',
    ...overrides,
  };
}

function setupBridges(options: {
  plugins?: MarketplaceCatalogEntry[];
  mcp?: ServiceMcpState;
  mcpAuthStart?: ReturnType<typeof vi.fn>;
  mcpConnect?: ReturnType<typeof vi.fn>;
  mcpStatus?: ReturnType<typeof vi.fn>;
}) {
  const submit = vi.fn(async () => ({}));
  const openItem = vi.fn(async () => {});
  const mcpAuthStart = options.mcpAuthStart ?? vi.fn(async () => ({}));
  const mcpConnect = options.mcpConnect ?? vi.fn(async () => ({}));
  const mcpState: ServiceMcpState = options.mcp ?? { servers: [], approvalNotice: false };
  const mcpStatus = options.mcpStatus ?? vi.fn(async () => mcpState);
  const listeners = new Set<(event: { type: string }) => void>();
  const onChange = vi.fn((listener: (event: { type: string }) => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  });
  const plugins = options.plugins ?? [];

  window.desktop = {
    platform: 'darwin',
    agent: { submit },
    service: {
      status: vi.fn(async () => ({ state: 'connected' })),
      pluginCatalog: vi.fn(async () => ({
        version: 1 as const,
        generatedAt: '2026-12-07T00:00:00Z',
        stale: false,
        plugins,
      })),
      mcpStatus,
      mcpAuthStart,
      mcpConnect,
      onChange,
    },
    settings: { openItem },
  } as unknown as DesktopBridge;

  queryClient.setQueryData(bridgeKeys.serviceStatus, { state: 'connected' });
  queryClient.setQueryData(MARKETPLACE_CATALOG_KEY, {
    version: 1,
    generatedAt: '2026-12-07T00:00:00Z',
    stale: false,
    plugins,
  });
  queryClient.setQueryData(serviceListKeys.mcp, mcpState);
  return {
    submit,
    openItem,
    mcpAuthStart,
    mcpConnect,
    emitServiceChange: (event: { type: string }) => {
      for (const listener of listeners) listener(event);
    },
  };
}

function makeMcpRow(
  serverId: string,
  state: 'ready' | 'auth_required' | 'disconnected',
  pluginId = '',
) {
  return {
    serverId,
    state,
    lastError: '',
    disabled: false,
    approval: 'notRequired' as const,
    toolCount: state === 'ready' ? 2 : 0,
    resourceCount: 0,
    promptCount: 0,
    pluginId,
    readOnly: Boolean(pluginId),
  };
}

function makeTaskTurns(overrides: Partial<TaskTurns> = {}): TaskTurns {
  return {
    taskId: 'task-1',
    title: 'Triage bugs',
    runs: [baseRun()],
    busy: false,
    ...overrides,
  };
}

describe('McpAuthBanners', () => {
  beforeEach(() => {
    queryClient.clear();
  });

  afterEach(() => {
    queryClient.clear();
    delete (window as { desktop?: DesktopBridge }).desktop;
  });

  it('deduplicates mcpAuthRequired steps per (pluginId, serverId) and keeps structuredDetails null', () => {
    const steps: ViewBlock[] = [
      makeAuthStep('c1', {
        type: 'mcpAuthRequired',
        pluginId: 'linear',
        serverId: 'linear:mcp',
        reason: 'auth_required',
      }),
      makeAuthStep('c2', {
        type: 'mcpAuthRequired',
        pluginId: 'databricks',
        serverId: 'databricks:mcp',
        reason: 'needs_config',
      }),
      makeAuthStep('c3', {
        type: 'mcpAuthRequired',
        pluginId: 'linear',
        serverId: 'linear:mcp',
        reason: 'needs_config',
      }),
    ];

    expect(mcpAuthRequiredIn(steps)).toEqual([
      {
        type: 'mcpAuthRequired',
        pluginId: 'databricks',
        serverId: 'databricks:mcp',
        reason: 'needs_config',
      },
      {
        type: 'mcpAuthRequired',
        pluginId: 'linear',
        serverId: 'linear:mcp',
        reason: 'needs_config',
      },
    ]);
    const first = steps[0]?.source;
    expect(first?.kind === 'tool' ? structuredDetails(first) : undefined).toBeNull();
  });

  it('handles signIn -> connected -> resumed flow end to end', async () => {
    const user = userEvent.setup();
    let serverState: 'auth_required' | 'disconnected' = 'auth_required';
    const mcpAuthStart = vi.fn(async () => ({ authenticated: false, mode: 'oauth' }));
    const mcpConnect = vi.fn(async () => ({}));
    const mcpStatus = vi.fn(async () => ({
      approvalNotice: false,
      servers: [makeMcpRow('linear:mcp', serverState, 'linear')],
    }));
    const { submit, emitServiceChange } = setupBridges({
      plugins: [
        makeCatalogEntry({
          id: 'linear',
          title: { en: 'Linear', zh: 'Linear' },
          mcpServerIds: ['linear:mcp'],
        }),
      ],
      mcpAuthStart,
      mcpConnect,
      mcpStatus,
    });

    const steps = [
      makeAuthStep('c1', {
        type: 'mcpAuthRequired',
        pluginId: 'linear',
        serverId: 'linear:mcp',
        reason: 'auth_required',
      }),
    ];
    render(
      <TaskTurnsContext value={makeTaskTurns()}>
        <McpAuthBanners steps={steps} last />
      </TaskTurnsContext>,
    );

    expect(screen.getByText('Sign in to Linear to continue')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Connect Linear' }));
    expect(mcpAuthStart).toHaveBeenCalledWith('linear:mcp');

    serverState = 'disconnected';
    act(() => {
      emitServiceChange({ type: 'extensions' });
    });

    expect(await screen.findByText('Linear is connected')).toBeVisible();
    expect(mcpConnect).toHaveBeenCalledWith('linear:mcp');
    const resumeButton = screen.getByRole('button', { name: 'Resume task' });
    expect(resumeButton).toBeVisible();

    await user.click(resumeButton);
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: 'task-1',
        policy: null,
        input: expect.objectContaining({
          text: 'Linear is connected now. Please continue the previous task.',
        }),
      }),
    );
    expect(screen.getByText('Resumed with Linear')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Resume task' })).toBeNull();
  });

  it('handles config state and opens the plugin page in Settings', async () => {
    const user = userEvent.setup();
    const { openItem } = setupBridges({
      plugins: [
        makeCatalogEntry({
          id: 'databricks',
          title: { en: 'Databricks', zh: 'Databricks' },
          setupKind: 'form',
          needsConfig: true,
          connectionState: 'needs_config',
          mcpServerIds: ['databricks:mcp'],
        }),
      ],
    });

    const steps = [
      makeAuthStep('c1', {
        type: 'mcpAuthRequired',
        pluginId: 'databricks',
        serverId: 'databricks:mcp',
        reason: 'needs_config',
      }),
    ];
    render(
      <TaskTurnsContext value={makeTaskTurns()}>
        <McpAuthBanners steps={steps} last />
      </TaskTurnsContext>,
    );

    expect(screen.getByText('Add Databricks connection details to continue')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Enter details' }));
    expect(openItem).toHaveBeenCalledWith({ section: 'extensions', plugin: 'databricks' });
  });

  it('reflects live ready MCP state and falls back to mcpAuthStart for personal servers', async () => {
    const user = userEvent.setup();
    const mcpAuthStart = vi.fn(async () => ({}));
    setupBridges({
      mcp: {
        approvalNotice: false,
        servers: [
          makeMcpRow('personal-ready', 'ready'),
          makeMcpRow('personal-oauth', 'auth_required'),
        ],
      },
      mcpAuthStart,
    });

    const steps = [
      makeAuthStep('c1', {
        type: 'mcpAuthRequired',
        serverId: 'personal-ready',
        reason: 'auth_required',
      }),
      makeAuthStep('c2', {
        type: 'mcpAuthRequired',
        serverId: 'personal-oauth',
        reason: 'auth_required',
      }),
    ];
    render(
      <TaskTurnsContext value={makeTaskTurns()}>
        <McpAuthBanners steps={steps} last={false} />
      </TaskTurnsContext>,
    );

    expect(screen.getByText('personal-ready is connected')).toBeVisible();
    // Historical turn hides the Resume button and shows the settled note.
    expect(screen.queryByRole('button', { name: 'Resume task' })).toBeNull();
    expect(screen.getByText('Available from your next message.')).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Connect personal-oauth' }));
    expect(mcpAuthStart).toHaveBeenCalledWith('personal-oauth');
  });
});
