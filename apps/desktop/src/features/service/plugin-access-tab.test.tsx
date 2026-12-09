import { fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginPermissionsOverview, PluginRuntimeStatus } from '@atd/agent-contracts';
import { bridgeKeys } from '../../lib/bridge-cache';
import { queryClient } from '../../lib/query-client';
import type { ExtensionMcpRow } from './extension-rows';
import { PluginAccessTab } from './plugin-access-tab';
import { makeDetail } from './plugin-connect-test-fixtures';
import { PluginTabMcpList } from './plugin-tab-mcp-row';
import { useMcpConfig } from './use-mcp-config';
import { consentKeys } from './use-plugin-consents';
import { serviceListKeys } from './use-service';

const mockService = {
  restartPluginRuntime: vi.fn(),
  stopPluginRuntime: vi.fn(),
  setPluginResident: vi.fn(),
  revokePluginConsent: vi.fn(),
  mcpServers: vi.fn(),
  onChange: vi.fn(() => () => undefined),
};
const noop = vi.fn();

vi.mock('./extension-writes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./extension-writes')>()),
  serviceApi: () => mockService,
}));

function makeAuthMcpRow(overrides: Partial<ExtensionMcpRow> = {}): ExtensionMcpRow {
  return {
    pluginId: 'user',
    readOnly: false,
    serverId: 'personal-oauth',
    configRevision: 1,
    state: 'auth_required',
    lastError: '',
    disabled: false,
    approval: 'notRequired',
    toolCount: 0,
    resourceCount: 0,
    promptCount: 0,
    endpoint: 'https://mcp.example.com/sse',
    ...overrides,
  };
}

function makeRuntimeStatus(overrides: Partial<PluginRuntimeStatus> = {}): PluginRuntimeStatus {
  return {
    pluginId: 'figma',
    name: 'Figma Toolkit',
    state: 'running',
    tier: 'sandboxed',
    trust: 'notEligible',
    resident: true,
    startedAt: new Date().toISOString(),
    usage: { rssBytes: 42 * 1024 * 1024, cpuPercent: 3 },
    limits: { rssBytes: 256 * 1024 * 1024, cpuPercent: 50 },
    ...overrides,
  };
}

function makePermissionsOverview(): PluginPermissionsOverview {
  return {
    pluginId: 'figma',
    pluginName: 'Figma Toolkit',
    enabled: true,
    permissionsHash: 'a'.repeat(64),
    unsupported: [],
    pending: [],
    changes: [],
    ask: { modules: [], resident: false, hooks: false },
    groups: [
      {
        tier: 'grant',
        entries: [
          { kind: 'resident', tier: 'grant', granted: true },
          {
            kind: 'module',
            module: 'net',
            tier: 'grant',
            ops: [
              {
                op: 'net.fetch',
                tier: 'grant',
                purpose: 'Access Figma REST API',
                hosts: ['api.figma.com'],
                reviewed: true,
              },
            ],
            anyHost: false,
            consent: 'granted',
            subjects: [],
          },
        ],
      },
      {
        tier: 'sensitive',
        entries: [
          {
            kind: 'module',
            module: 'clipboard',
            tier: 'sensitive',
            ops: [
              {
                op: 'clipboard.read',
                tier: 'sensitive',
                purpose: 'Read Figma URLs',
                reviewed: false,
              },
            ],
            anyHost: false,
            consent: 'granted',
            subjects: [],
          },
          {
            kind: 'hook',
            event: 'tool.before',
            mode: 'observe',
            tier: 'sensitive',
            reviewed: true,
          },
        ],
      },
    ],
  };
}

describe('PluginTabMcpRow manual OAuth, PluginAccessTab, and useMcpConfig error handling', () => {
  afterEach(() => {
    queryClient.clear();
    vi.clearAllMocks();
    Reflect.deleteProperty(window, 'desktop');
  });

  it('submits manual OAuth authorization codes on PluginTabMcpRow and hides input when server is disabled', () => {
    const onAuthComplete = vi.fn();
    const row = makeAuthMcpRow();
    const { rerender } = render(
      <PluginTabMcpList
        title="MCP"
        pluginName="Personal"
        pluginEnabled
        items={[{ row, description: 'Sign-in required', match: null }]}
        detailItems={[]}
        connected
        busyId={null}
        busy={false}
        issues={{}}
        lockedReason={null}
        onOpen={noop}
        onConnect={noop}
        onAuthStart={noop}
        onAuthComplete={onAuthComplete}
        onRequestApproval={noop}
        onWithdrawApproval={noop}
        onEnabled={noop}
        onRemove={noop}
      />,
    );

    const input = screen.getByLabelText('Authorization code');
    const submit = screen.getByRole('button', { name: 'Complete authentication' });
    expect(submit).toBeDisabled();

    fireEvent.change(input, { target: { value: '  oauth-code-123  ' } });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    expect(onAuthComplete).toHaveBeenCalledWith('personal-oauth', 'oauth-code-123');

    fireEvent.change(input, { target: { value: 'enter-code-456' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onAuthComplete).toHaveBeenCalledWith('personal-oauth', 'enter-code-456');

    rerender(
      <PluginTabMcpList
        title="MCP"
        pluginName="Personal"
        pluginEnabled
        items={[{ row: makeAuthMcpRow({ disabled: true }), description: 'Disabled', match: null }]}
        detailItems={[]}
        connected
        busyId={null}
        busy={false}
        issues={{}}
        lockedReason={null}
        onOpen={noop}
        onConnect={noop}
        onAuthStart={noop}
        onAuthComplete={onAuthComplete}
        onRequestApproval={noop}
        onWithdrawApproval={noop}
        onEnabled={noop}
        onRemove={noop}
      />,
    );
    expect(screen.queryByLabelText('Authorization code')).not.toBeInTheDocument();
  });

  it('renders PluginAccessTab in one calm .plugin-flow-group with runtime controls, resident toggle, and permission rows', async () => {
    const plugin = {
      ...makeDetail(true).plugin,
      id: 'figma',
      name: 'figma',
      displayName: 'Figma Toolkit',
      runtime: { entry: 'runtime/index.mjs' },
    };
    const runtime = makeRuntimeStatus();
    const overview = makePermissionsOverview();
    queryClient.setQueryData([...bridgeKeys.serviceLists, 'pluginRuntime', 'figma'], runtime);
    queryClient.setQueryData(consentKeys.permissions('figma'), overview);
    mockService.restartPluginRuntime.mockResolvedValue(runtime);
    mockService.stopPluginRuntime.mockResolvedValue({ ...runtime, state: 'stopped' });
    mockService.setPluginResident.mockResolvedValue(overview);
    mockService.revokePluginConsent.mockResolvedValue(overview);
    Object.defineProperty(window, 'desktop', {
      configurable: true,
      value: { service: mockService },
    });

    const { container } = render(
      <PluginAccessTab
        plugin={plugin}
        name="Figma Toolkit"
        connected
        locked={false}
        hasPermissions
      />,
    );

    expect(container.querySelectorAll('.plugin-flow-group')).toHaveLength(1);
    expect(container.querySelector('h3, h4')).toBeNull();
    expect(container.querySelector('[data-slot="item-media"]')).toBeNull();

    expect(screen.getByText('Sandboxed runtime')).toBeInTheDocument();
    expect(screen.getByText('Running')).toBeInTheDocument();
    expect(screen.getByText('Fetch from the web')).toBeInTheDocument();
    expect(screen.getByText('Asked once')).toHaveClass('plugin-text-subtle');
    expect(screen.getByText('Use your clipboard')).toBeInTheDocument();
    expect(screen.getAllByText('Sensitive', { selector: '.text-status-amber' })).toHaveLength(2);
    expect(screen.getByText('· New')).toBeInTheDocument();
    expect(screen.getByText('· Hook')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
    await waitFor(() => expect(mockService.restartPluginRuntime).toHaveBeenCalledWith('figma'));
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(mockService.stopPluginRuntime).toHaveBeenCalledWith('figma'));

    fireEvent.click(screen.getByRole('switch', { name: 'Keep running in the background' }));
    await waitFor(() => expect(mockService.setPluginResident).toHaveBeenCalledWith('figma', false));

    fireEvent.click(screen.getByRole('switch', { name: 'Allow: Fetch from the web' }));
    await waitFor(() =>
      expect(mockService.revokePluginConsent).toHaveBeenCalledWith({ id: 'figma', module: 'net' }),
    );
  });

  it('surfaces fetch errors in useMcpConfig instead of masking an uncached server as missing', async () => {
    queryClient.setQueryData(serviceListKeys.mcpServers, [
      {
        serverId: 'cached-srv',
        transport: 'http',
        url: 'https://cached.example.com/mcp',
        command: '',
        args: [],
        cwd: '',
        disabled: false,
        envNames: [],
        headerNames: [],
      },
    ]);
    mockService.mcpServers.mockRejectedValue(new Error('service unavailable'));
    Object.defineProperty(window, 'desktop', {
      configurable: true,
      value: { service: mockService },
    });

    const { result } = renderHook(() => useMcpConfig('uncached-srv', true));
    await waitFor(() =>
      expect(result.current.loaded).toEqual({
        serverId: 'uncached-srv',
        error: 'service unavailable',
      }),
    );
  });
});
