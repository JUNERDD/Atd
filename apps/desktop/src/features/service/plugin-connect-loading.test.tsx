import { useRef } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MarketplaceCatalogEntry, PluginInstallPreview } from '@atd/agent-contracts';
import { TooltipProvider } from '@atd/ui/components/tooltip';
import { bridgeKeys } from '../../lib/bridge-cache';
import { queryClient } from '../../lib/query-client';
import { useConnectSessionLoader } from './plugin-connect-auth-watch';
import { ensurePluginInstalled, ReviewRequiredError } from './plugin-connect-flows';
import { initialConnectState } from './plugin-connect-ops';
import { ConnectLoadingPlaceholder } from './plugin-connect-placeholder';
import { resolveConnectLoadingVariant } from './plugin-connect-session';
import { makeDetail, makeEntry, makePreview } from './plugin-connect-test-fixtures';
import { PluginPreinstallSummary } from './plugin-preinstall-summary';
import {
  clearCatalogPreviewCache,
  evictCatalogPreview,
  fetchCatalogPreview,
  getCachedCatalogPreview,
} from './plugin-preview-cache';
import { serviceListKeys } from './use-service';

const mockService = {
  previewPlugin: vi.fn(),
  installPlugin: vi.fn(),
};

vi.mock('./extension-writes', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./extension-writes')>();
  return { ...actual, serviceApi: () => mockService };
});

function makeFormPreview(): PluginInstallPreview {
  const preview = makePreview();
  preview.plugin.atd = {
    engines: { atd: '^1.1.0' },
    permissions: { capabilities: [], hooks: [] },
    locales: {
      en: { tokenTitle: 'API Token', tokenDesc: 'Stored in macOS Keychain.' },
      zh: { tokenTitle: 'API 令牌', tokenDesc: '安全存储在 macOS 钥匙串中。' },
    },
    settings: {
      source: 'settings.schema.json',
      schema: {
        type: 'object',
        required: ['token'],
        properties: {
          token: {
            type: 'string',
            title: '%tokenTitle%',
            description: '%tokenDesc%',
            writeOnly: true,
          },
        },
      },
    },
  };
  return preview;
}

describe('plugin connect loading placeholders and preview cache', () => {
  afterEach(() => {
    clearCatalogPreviewCache();
    queryClient.clear();
    vi.clearAllMocks();
  });

  it('predicts geometry-matched loading variants from target mode and catalog entry', () => {
    expect(resolveConnectLoadingVariant({ pluginId: 'a', mode: 'config' }, makeEntry(1))).toBe(
      'form',
    );
    expect(
      resolveConnectLoadingVariant(
        { pluginId: 'a', mode: 'add' },
        { ...makeEntry(1), setupKind: 'form' },
      ),
    ).toBe('form');
    expect(
      resolveConnectLoadingVariant(
        { pluginId: 'a', mode: 'add' },
        { ...makeEntry(1), setupKind: 'local' },
      ),
    ).toBe('local');
    expect(resolveConnectLoadingVariant({ pluginId: 'a', mode: 'add' }, makeEntry(3))).toBe(
      'review',
    );
    expect(resolveConnectLoadingVariant({ pluginId: 'a', mode: 'add' }, null)).toBe('review');
    expect(
      resolveConnectLoadingVariant(
        { pluginId: 'a', mode: 'auth' },
        { ...makeEntry(1), installed: true, connectionState: 'needs_approval' },
      ),
    ).toBe('local');
    expect(
      resolveConnectLoadingVariant(
        { pluginId: 'a', mode: 'auth', forceReauth: true },
        { ...makeEntry(1), installed: true, connectionState: 'needs_config', setupKind: 'form' },
      ),
    ).toBe('action');
  });

  it('renders geometry-matched skeletons inside LoadingPlaceholder for form, review, and action', () => {
    const { container, rerender } = render(
      <ConnectLoadingPlaceholder variant="form" label="Preparing Acme…" />,
    );
    expect(container.querySelector('output.loading-placeholder[aria-busy="true"]')).not.toBeNull();
    expect(
      container.querySelector('.plugin-flow-group .plugin-flow-fields .settings-field'),
    ).not.toBeNull();
    expect(container.querySelector('.plugin-flow-group .plugin-flow-footer-row')).not.toBeNull();
    expect(container.querySelector('[data-slot="spinner"]')).toBeNull();

    rerender(<ConnectLoadingPlaceholder variant="review" label="Preparing Acme…" />);
    expect(container.querySelectorAll('.plugin-flow-group .plugin-flow-row')).toHaveLength(3);
    expect(container.querySelector('.plugin-flow-group .extension-detail-fields')).toBeNull();

    rerender(<ConnectLoadingPlaceholder variant="local" label="Checking Acme…" />);
    expect(container.querySelector('.plugin-flow-group .plugin-flow-row')).not.toBeNull();
    expect(container.querySelector('.plugin-flow-fields')).toBeNull();
  });

  it('reserves the preinstall tabs placeholder while loading and renders tabs when preview resolves', () => {
    const entry = { ...makeEntry(1), setupKind: 'form' as const };
    const { container, rerender } = render(
      <TooltipProvider>
        <PluginPreinstallSummary catalogEntry={entry} preview={null} language="en" loading />
      </TooltipProvider>,
    );
    expect(
      container.querySelector(
        '.loading-placeholder-delayed.plugin-preinstall-tabs-placeholder .tab-strip[data-variant="line"]',
      ),
    ).not.toBeNull();
    expect(container.querySelector('[aria-busy="true"]')).toBeNull();

    rerender(
      <TooltipProvider>
        <PluginPreinstallSummary
          catalogEntry={entry}
          preview={null}
          language="en"
          loading={false}
        />
      </TooltipProvider>,
    );
    expect(container.querySelector('.plugin-preinstall-tabs-placeholder')).toBeNull();
    expect(container.querySelector('.plugin-preinstall-head')).toHaveTextContent('API key');

    const preview = makePreview();
    preview.plugin.components = [
      {
        kind: 'mcp',
        name: 'zoho-bigin',
        source: 'mcp.json',
        transport: {
          type: 'http',
          protocol: 'streamable-http',
          url: 'https://bigin.example.com/mcp',
          headers: {},
        },
      },
    ];
    rerender(
      <TooltipProvider>
        <PluginPreinstallSummary catalogEntry={entry} preview={preview} language="en" loading />
      </TooltipProvider>,
    );
    expect(container.querySelector('.loading-placeholder-delayed')).toBeNull();
    expect(screen.getByRole('tab', { name: /^MCP\s*1$/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('acme:zoho-bigin')).toBeInTheDocument();
  });

  it('caches and deduplicates catalog previews and hydrates revisit initialConnectState synchronously', async () => {
    const preview = makeFormPreview();
    const entry = { ...makeEntry(1), setupKind: 'form' as const };
    let resolveFetch!: (value: PluginInstallPreview) => void;
    mockService.previewPlugin.mockImplementation(
      () =>
        new Promise<PluginInstallPreview>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const first = fetchCatalogPreview('acme', entry);
    const second = fetchCatalogPreview('acme', entry);
    expect(mockService.previewPlugin).toHaveBeenCalledTimes(1);
    resolveFetch(preview);
    await expect(Promise.all([first, second])).resolves.toEqual([preview, preview]);

    const zhState = initialConnectState({ pluginId: 'acme', mode: 'add' }, entry, 'zh-CN');
    expect(zhState.step).toBe('form');
    expect(zhState.preview).toBe(preview);
    expect(zhState.fields).toHaveLength(1);
    expect(zhState.fields[0]?.title).toBe('API 令牌');

    const localEntry = { ...makeEntry(1), setupKind: 'local' as const };
    const localState = initialConnectState({ pluginId: 'acme', mode: 'add' }, localEntry, 'en');
    expect(localState.step).toBe('loading');
    expect(localState.preview).toBe(preview);

    // Integrity mismatch invalidates the cached preview.
    expect(getCachedCatalogPreview('acme', { ...entry, integrity: 'sha512-different' })).toBeNull();
  });

  it('hydrates review step from cached L2-L4 preview and config mode from cached PluginDetail', async () => {
    const reviewPreview = makePreview({ capabilities: true });
    const l3Entry = makeEntry(3);
    mockService.previewPlugin.mockResolvedValue(reviewPreview);
    await fetchCatalogPreview('acme', l3Entry);

    const reviewState = initialConnectState({ pluginId: 'acme', mode: 'add' }, l3Entry, 'en');
    expect(reviewState.step).toBe('review');
    expect(reviewState.preview).toBe(reviewPreview);

    const detail = makeDetail(true);
    detail.settings = {
      schema: {
        type: 'object',
        properties: { host: { type: 'string', title: 'Host' } },
      },
      values: { host: { set: true, value: 'cloud.example.com' } },
    };
    queryClient.setQueryData(serviceListKeys.plugin('acme'), detail);
    const configState = initialConnectState({ pluginId: 'acme', mode: 'config' }, l3Entry, 'en');
    expect(configState.step).toBe('form');
    expect(configState.storedSettings).toBe(detail.settings);
    expect(configState.draft.host).toBe('cloud.example.com');
  });

  it('invalidates cached previews on service epoch change, eviction, and expired install retry', async () => {
    const preview = makePreview();
    const entry = makeEntry(1);
    queryClient.setQueryData(bridgeKeys.serviceStatus, { state: 'connected', epoch: 'ep-1' });
    mockService.previewPlugin.mockResolvedValueOnce(preview);
    await fetchCatalogPreview('acme', entry);
    expect(getCachedCatalogPreview('acme', entry)).toBe(preview);

    queryClient.setQueryData(bridgeKeys.serviceStatus, { state: 'connected', epoch: 'ep-2' });
    expect(getCachedCatalogPreview('acme', entry)).toBeNull();

    const freshPreview = { ...makePreview(), previewId: 'prev-2' };
    mockService.previewPlugin.mockResolvedValueOnce(preview);
    await fetchCatalogPreview('acme', entry);
    mockService.installPlugin
      .mockRejectedValueOnce(
        new Error('The install preview "prev-1" does not exist or has expired.'),
      )
      .mockResolvedValueOnce(makeDetail(true));
    mockService.previewPlugin.mockResolvedValueOnce(freshPreview);

    const installed = await ensurePluginInstalled({
      pluginId: 'acme',
      installed: false,
      detail: null,
      preview,
      enable: true,
    });
    expect(installed.added).toBe(true);
    expect(mockService.installPlugin).toHaveBeenNthCalledWith(2, 'prev-2', true);
    expect(getCachedCatalogPreview('acme', entry)).toBeNull();

    // Still enforces permission review when refreshed preview adds capabilities.
    mockService.installPlugin.mockRejectedValueOnce(
      new Error('The install preview "prev-1" does not exist or has expired.'),
    );
    mockService.previewPlugin.mockResolvedValueOnce(makePreview({ runtime: true }));
    await expect(
      ensurePluginInstalled({
        pluginId: 'acme',
        installed: false,
        detail: null,
        preview,
        enable: true,
      }),
    ).rejects.toBeInstanceOf(ReviewRequiredError);

    evictCatalogPreview('acme');
    expect(getCachedCatalogPreview('acme', entry)).toBeNull();
  });

  it('passively hydrates previews for uninstalled L1 oauth/instant plugins and swallows errors', async () => {
    const preview = makePreview();
    const oauthEntry: MarketplaceCatalogEntry = { ...makeEntry(1), setupKind: 'oauth' };
    const instantEntry: MarketplaceCatalogEntry = { ...makeEntry(1), setupKind: 'instant' };
    const onPreview = vi.fn();
    const onError = vi.fn();

    function LoaderHarness({ entry }: { entry: MarketplaceCatalogEntry }) {
      const initializedRef = useRef(true);
      useConnectSessionLoader({
        initializedRef,
        request: { pluginId: 'acme', mode: 'add' },
        entry,
        catalogLoading: false,
        installed: false,
        hasPreview: false,
        language: 'en',
        initTick: 0,
        onLoaded: vi.fn(),
        onPreview,
        onError,
      });
      return null;
    }

    mockService.previewPlugin.mockResolvedValueOnce(preview);
    const { unmount } = render(<LoaderHarness entry={oauthEntry} />);
    await waitFor(() => expect(onPreview).toHaveBeenCalledWith(preview));
    expect(onError).not.toHaveBeenCalled();
    unmount();

    clearCatalogPreviewCache();
    onPreview.mockClear();
    mockService.previewPlugin.mockRejectedValueOnce(new Error('offline'));
    render(<LoaderHarness entry={instantEntry} />);
    await waitFor(() => expect(mockService.previewPlugin).toHaveBeenCalledTimes(2));
    expect(onPreview).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });
});
