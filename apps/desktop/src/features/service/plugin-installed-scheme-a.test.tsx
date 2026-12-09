import { fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginSummary } from '@atd/agent-contracts';
import { TooltipProvider } from '@atd/ui/components/tooltip';
import { showToast } from '../../components/toast-store';
import { queryClient } from '../../lib/query-client';
import { makeDetail, makeMcpRow, makePreview } from './plugin-connect-test-fixtures';
import { PluginItemTabs } from './plugin-item-tabs';
import { PluginSettingsForm } from './plugin-settings-form';
import { ConnectedSingleMcpGroup } from './plugin-single-mcp-group';
import { PluginTabMcpList } from './plugin-tab-mcp-row';
import type { ExtensionItemMatches } from './use-extension-matches';
import type { Extensions } from './use-extensions';
import { usePluginPageConnect, type PluginItemActions } from './use-plugin-item-actions';
import {
  resolvePluginInlineStatus,
  resolveSafeHomepageUrl,
  type usePluginPageState,
} from './use-plugin-page-state';
import { serviceListKeys } from './use-service';

const mockService = { installPlugin: vi.fn(), mcpServerTools: vi.fn(), mcpConnect: vi.fn() };
const noop = vi.fn();

vi.mock('./extension-writes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./extension-writes')>()),
  serviceApi: () => mockService,
}));
vi.mock('../../components/toast-store', () => ({ showToast: vi.fn(), showErrorToast: vi.fn() }));
vi.mock('./plugin-connect-ops', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./plugin-connect-ops')>()),
  invalidatePluginQueries: vi.fn().mockResolvedValue(undefined),
}));

type Split<S extends string> = S extends `${infer H} ${infer T}` ? H | Split<T> : S;
const noopMap = <S extends string>(names: S) =>
  Object.fromEntries(names.split(' ').map((key) => [key, noop])) as Record<Split<S>, typeof noop>;

const ACTIONS = {
  ...noopMap(
    'openCommand setItemEnabled setServiceItemEnabled mcpConnect mcpAuthStart mcpAuthComplete mcpRequestApproval mcpWithdrawApproval deleteSkill deleteAgent removeServer',
  ),
  setAgentPermissions: () => Promise.resolve(true),
  restoreBuiltin: () => Promise.resolve(undefined),
  mcpLogout: () => Promise.resolve(true),
} as unknown as PluginItemActions;

const multiPlugin = (overrides: Partial<PluginSummary> = {}): PluginSummary => {
  const base = makeDetail(true).plugin;
  return {
    ...base,
    id: 'firebase',
    name: 'firebase',
    displayName: 'Firebase',
    revision: 'a'.repeat(32),
    counts: { ...base.counts, skill: 2, command: 1, agent: 1, mcp: 1 },
    ...overrides,
  };
};

function seedTools(serverId: string, names: string[]) {
  queryClient.setQueryData([...serviceListKeys.mcp, 'tools', serverId, 1, names.length], {
    serverId,
    tools: names.map((name) => ({ name, title: name, description: `${name} tool` })),
  });
  Object.defineProperty(window, 'desktop', { configurable: true, value: { service: mockService } });
}

describe('Scheme A installed plugin tabs, single-MCP group, status, and in-place updates', () => {
  afterEach(() => {
    queryClient.clear();
    vi.clearAllMocks();
    Reflect.deleteProperty(window, 'desktop');
  });

  it('orders Skills before Commands, renders iconless hairline rows, and wires Duplicate to Personal', () => {
    const onDuplicate = vi.fn();
    const items: ExtensionItemMatches = {
      skills: [
        {
          row: {
            pluginId: 'firebase',
            readOnly: true,
            name: 'firebase:deploy',
            description: 'Deploy hosting',
            sourceKind: 'plugin',
            system: false,
            builtin: null,
            revision: '',
            enabled: true,
          },
          description: 'Deploy hosting',
          match: null,
        },
      ],
      commands: [
        {
          row: {
            pluginId: 'firebase',
            itemName: 'firebase:spec',
            id: 'cmd-1',
            name: 'figma-spec',
            description: 'Generate specs',
            enabled: true,
            templateId: null,
          },
          description: 'Generate specs',
          match: null,
        },
      ],
      agents: [],
      mcp: [
        {
          row: makeMcpRow({ pluginId: 'firebase', serverId: 'firebase:mcp' }),
          description: 'Ready',
          match: null,
        },
      ],
    };
    const { container } = render(
      <TooltipProvider>
        <PluginItemTabs
          plugin={multiPlugin()}
          items={items}
          agentRows={[]}
          connected
          busy={null}
          mcpBusyId={null}
          mcpIssues={{}}
          detailItems={[]}
          actions={ACTIONS}
          onOpen={noop}
          memory={false}
          presets={[]}
          settings={null}
          openSettings={false}
          onDuplicate={onDuplicate}
        />
      </TooltipProvider>,
    );

    expect(screen.getAllByRole('tab').map((tab) => tab.textContent?.trim())).toEqual([
      'Skills1',
      'Commands1',
      'MCP1',
    ]);
    expect(container.querySelector('.plugin-flow-group .plugin-flow-row')).not.toBeNull();
    expect(container.querySelector('[data-slot="item-media"]')).toBeNull();
    const dupBtn = screen.getByRole('button', { name: 'Duplicate to Personal' });
    expect(dupBtn).toHaveClass('plugin-inline-link');
    fireEvent.click(dupBtn);
    expect(onDuplicate).toHaveBeenCalledWith('skill', 'firebase:deploy');
  });

  it('keeps multi-capability status Enabled when MCP is disabled while single-MCP shows Disabled', () => {
    const t = ((key: string) => key) as never;
    const check = (plugin: PluginSummary, serverId: string) =>
      resolvePluginInlineStatus({
        plugin,
        catalogEntry: null,
        mcpRows: [makeMcpRow({ pluginId: plugin.id, serverId, disabled: true })],
        connectStep: null,
        t,
      });

    expect(check(multiPlugin(), 'firebase:mcp')).toEqual({
      tone: 'green',
      label: 'extensions.plugins.page.statusEnabled',
    });
    expect(check(makeDetail(true).plugin, 'acme:api')).toEqual({
      tone: 'muted',
      label: 'extensions.plugins.page.statusDisabled',
    });
  });

  it('renders Single-MCP inside MCP 1 tab without Keychain subtitle, omits tools footer, and expands MCP tab rows', () => {
    const detail = makeDetail(true);
    seedTools('acme:api', ['search_pages', 'read_page']);
    const singleProps = {
      name: 'Acme',
      plugin: detail.plugin,
      detail,
      catalogEntry: null,
      mcpRow: makeMcpRow({ serverId: 'acme:api', oauthSignedIn: true, toolCount: 2 }),
      mcpConfig: null,
      mcpItem: null,
      mcpIssue: null,
      mcpBusy: false,
      locked: false,
      ...noopMap(
        'onReauthenticate onDisconnect onEditCredentials onEnableMcpServer onWithdrawApproval onConnect onOpenMcp',
      ),
    };
    const { container, rerender } = render(
      <TooltipProvider>
        <ConnectedSingleMcpGroup {...singleProps} />
      </TooltipProvider>,
    );
    expect(screen.getByRole('tab', { name: /^MCP\s*1$/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Authorized in browser')).toBeInTheDocument();
    expect(screen.queryByText('Stored encrypted in Mac Keychain')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Acme MCP server: Tools/i }));
    expect(screen.getByText('search_pages')).toBeInTheDocument();
    expect(container.querySelector('.plugin-tools-footer')).toBeNull();

    rerender(
      <TooltipProvider>
        <ConnectedSingleMcpGroup {...singleProps} showConnectionRow={false} />
      </TooltipProvider>,
    );
    expect(screen.getByRole('tab', { name: /^MCP\s*1$/ })).toBeInTheDocument();
    expect(screen.queryByText('Authorized in browser')).toBeNull();
    expect(screen.getByText('Acme MCP server')).toBeInTheDocument();

    seedTools('firebase:mcp', ['deploy_hosting']);
    const onOpen = vi.fn();
    render(
      <PluginTabMcpList
        title="MCP"
        pluginName="Firebase"
        pluginEnabled
        items={[
          {
            row: makeMcpRow({ pluginId: 'firebase', serverId: 'firebase:mcp', toolCount: 1 }),
            description: 'Ready',
            match: null,
          },
        ]}
        detailItems={[]}
        connected
        busyId={null}
        busy={false}
        issues={{}}
        lockedReason={null}
        onOpen={onOpen}
        {...noopMap(
          'onConnect onAuthStart onAuthComplete onRequestApproval onWithdrawApproval onEnabled onRemove',
        )}
      />,
    );
    expect(screen.getByText('Firebase MCP server')).toBeInTheDocument();
    expect(screen.getByText('firebase:mcp')).toHaveClass('plugin-text-subtle');
    fireEvent.click(screen.getByRole('button', { name: /Firebase MCP server: Tools/i }));
    expect(screen.getByText('deploy_hosting')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View details of Firebase MCP server' }));
    expect(onOpen).toHaveBeenCalledWith('firebase:mcp');
  });

  it('handles in-place update: up-to-date toast, zero-review install, and needsReview fallback', async () => {
    const current = makeDetail(true);
    current.plugin.revision = 'a'.repeat(32);
    const updated = makeDetail(true);
    updated.plugin.revision = 'c'.repeat(32);
    updated.plugin.version = '1.2.0';
    const previewUpdate = vi.fn();
    const replace = vi.fn();
    const onUpdateFallback = vi.fn();
    const page = {
      plugin: current.plugin,
      detail: current,
      catalogEntry: null,
      singleMcp: null,
      name: 'Acme',
      knownUninstalled: false,
      mcpServers: [],
      items: { commands: [], skills: [], agents: [], mcp: [] },
      replace,
    } as unknown as ReturnType<typeof usePluginPageState>;
    const extensions = {
      connected: true,
      setPluginEnabled: noop,
      pluginMutations: { previewUpdate, duplicate: noop },
    } as unknown as Extensions;
    const { result } = renderHook(() =>
      usePluginPageConnect({
        pluginId: 'acme',
        page,
        extensions,
        actions: ACTIONS,
        loggedOutIds: new Set(),
        onUpdateFallback,
        ...noopMap('onAddedInVisit onSetLoggedOut onClearLoggedOut onOpenItem'),
      }),
    );

    previewUpdate.mockResolvedValueOnce({
      ok: true,
      value: { ...makePreview(), revision: 'a'.repeat(32) },
    });
    result.current.handleUpdate();
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith({ kind: 'info', text: 'Already up to date' }),
    );
    expect(mockService.installPlugin).not.toHaveBeenCalled();

    const nextPreview = { ...makePreview(), previewId: 'prev-next', revision: 'c'.repeat(32) };
    nextPreview.plugin.manifest.version = '1.2.0';
    previewUpdate.mockResolvedValueOnce({ ok: true, value: nextPreview });
    mockService.installPlugin.mockResolvedValueOnce(updated);
    result.current.handleUpdate();
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith({ kind: 'info', text: 'Updated to v1.2.0' }),
    );
    expect(mockService.installPlugin).toHaveBeenCalledWith('prev-next');
    expect(replace).toHaveBeenCalledWith(updated);

    previewUpdate.mockResolvedValueOnce({
      ok: true,
      value: { ...makePreview({ capabilities: true }), revision: 'd'.repeat(32) },
    });
    result.current.handleUpdate();
    await waitFor(() => expect(onUpdateFallback).toHaveBeenCalledOnce());
  });

  it('validates https-only homepage URLs and renders PluginSettingsForm inside .plugin-flow-group without heading', () => {
    expect(resolveSafeHomepageUrl('http://insecure.test', 'https://firebase.google.com/docs')).toBe(
      'https://firebase.google.com/docs',
    );
    expect(resolveSafeHomepageUrl('javascript:alert(1)')).toBeUndefined();
    const settings = {
      schema: {
        type: 'object' as const,
        properties: {
          fileKey: { type: 'string' as const, title: 'File Key' },
          readOnly: { type: 'boolean' as const, title: 'Read-only mode' },
        },
      },
      values: {},
    };
    const { container } = render(
      <PluginSettingsForm
        settings={settings}
        disabled={false}
        pending={false}
        onSave={vi.fn().mockResolvedValue({ ok: true, value: makeDetail(true) })}
      />,
    );
    expect(container.querySelector('form.plugin-flow-group')).not.toBeNull();
    expect(container.querySelector('h3')).toBeNull();
    expect(container.querySelector('.plugin-flow-row [role="switch"]')).not.toBeNull();
    expect(container.querySelector('.plugin-flow-footer-row')).not.toBeNull();
  });
});
