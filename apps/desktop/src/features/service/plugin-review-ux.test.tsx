import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  PluginPermissionChange,
  PluginPermissionsOverview,
  PluginSummary,
} from '@atd/agent-contracts';
import { TooltipProvider } from '@atd/ui/components/tooltip';
import { queryClient } from '../../lib/query-client';
import { ExtensionPluginOpsRow } from './extension-ops-row';
import { PluginConsentAlerts } from './plugin-consent-alerts';
import * as consentStore from './plugin-consent-store';
import { makeDetail } from './plugin-connect-test-fixtures';
import { PluginDiagnostics } from './plugin-diagnostics';
import { consentKeys } from './use-plugin-consents';

const mockService = {
  pluginPermissions: vi.fn(),
  acceptPluginReview: vi.fn(),
};

vi.mock('./extension-writes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./extension-writes')>()),
  serviceApi: () => mockService,
}));

const REVISION = 'a'.repeat(32);
const HASH = 'b'.repeat(64);

function makeReviewPlugin(
  overrides: Partial<Omit<PluginSummary, 'review'>> & {
    review?: PluginSummary['review'] | null;
  } = {},
): PluginSummary {
  const base = makeDetail(true).plugin;
  const { review, ...rest } = overrides;
  const resolvedReview: PluginSummary['review'] =
    review === null
      ? undefined
      : (review ?? {
          state: 'needs-review',
          permissionsHash: HASH,
          diff: {
            capabilities: { added: [], removed: [] },
            hosts: { added: [], removed: [] },
            hooks: { added: [], removed: [] },
            executables: { added: [], removed: [] },
            kinds: { added: ['skill'], removed: [] },
          },
          allowed: { capabilities: [], hooks: [], executables: [], kinds: ['mcp'] },
        });
  return {
    ...base,
    id: 'notion',
    name: 'notion',
    displayName: 'Notion',
    revision: REVISION,
    counts: { ...base.counts, skill: 5, mcp: 1 },
    ...(resolvedReview ? { review: resolvedReview } : {}),
    ...rest,
  };
}

function makeOverview(
  changes: PluginPermissionChange[],
  pending: PluginPermissionsOverview['pending'] = [],
): PluginPermissionsOverview {
  return {
    pluginId: 'notion',
    pluginName: 'Notion',
    enabled: true,
    permissionsHash: HASH,
    groups: [],
    unsupported: [],
    ask: { modules: [], resident: false, hooks: false },
    pending,
    changes,
  };
}

function seedOverview(overview: PluginPermissionsOverview) {
  queryClient.setQueryData(consentKeys.permissions(overview.pluginId), overview);
  mockService.pluginPermissions.mockResolvedValue(overview);
  Object.defineProperty(window, 'desktop', { configurable: true, value: { service: mockService } });
}

describe('Plugin review UX: single-line notice strip, focused glass sheet, and list review focus', () => {
  afterEach(() => {
    queryClient.clear();
    vi.clearAllMocks();
    Reflect.deleteProperty(window, 'desktop');
  });

  it('keeps content-only reviews in a calm single-line notice strip and translates kinds inside the dialog', async () => {
    const plugin = makeReviewPlugin();
    seedOverview(makeOverview([{ section: 'kinds', change: 'added', id: 'skill', kind: 'skill' }]));

    const { container } = render(
      <PluginConsentAlerts plugin={plugin} name="Notion" connected={true} />,
    );

    const bar = container.querySelector('.plugin-notice-bar[data-tone="amber"]');
    expect(bar).toBeInTheDocument();
    expect(bar).toHaveTextContent('Update adds Skills (5 items). Confirm to enable.');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText('Accept changes')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Review changes' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Review what’s new in Notion')).toBeInTheDocument();
    expect(within(dialog).getByText('Skills')).toBeInTheDocument();
    expect(within(dialog).getByText('5')).toBeInTheDocument();
    expect(within(dialog).queryByText('New content')).not.toBeInTheDocument();
    expect(within(dialog).queryByText('skill')).not.toBeInTheDocument();
    expect(within(dialog).queryByText('Kind of content')).not.toBeInTheDocument();

    // Choosing "Not now" closes the sheet and leaves the notice strip available for later review.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Review changes' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Review changes' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('auto-opens once when entering with focus="review" and stays closed after dismissal', async () => {
    const plugin = makeReviewPlugin();
    seedOverview(makeOverview([{ section: 'kinds', change: 'added', id: 'skill', kind: 'skill' }]));

    render(<PluginConsentAlerts plugin={plugin} name="Notion" connected={true} focus="review" />);

    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Review changes' })).toBeInTheDocument();
  });

  it('sorts changes by risk, shows inline accept errors, and submits acceptPluginReview', async () => {
    const plugin = makeReviewPlugin({
      review: {
        state: 'needs-review',
        permissionsHash: HASH,
        diff: {
          capabilities: {
            added: [{ op: 'memory.read', purpose: 'Read notes' }],
            removed: [],
          },
          hosts: { added: ['*'], removed: [] },
          hooks: { added: [], removed: [] },
          executables: { added: [], removed: [] },
          kinds: { added: ['skill'], removed: [] },
        },
        allowed: { capabilities: [], hooks: [], executables: [], kinds: ['mcp'] },
      },
    });
    seedOverview(
      makeOverview([
        { section: 'kinds', change: 'added', id: 'skill', kind: 'skill' },
        { section: 'code', change: 'added', id: 'runtime:dist/index.js' },
        {
          section: 'permissions',
          change: 'removed',
          id: 'web.search',
          tier: 'grant',
          purpose: 'Old search',
        },
        {
          section: 'permissions',
          change: 'changed',
          id: 'net.fetch',
          tier: 'grant',
          purpose: 'Sync workspace',
          from: ['api.notion.com'],
          to: ['api.notion.com', '*'],
        },
        {
          section: 'permissions',
          change: 'added',
          id: 'memory.read',
          tier: 'sensitive',
          purpose: 'Read notes',
        },
      ]),
    );
    mockService.acceptPluginReview
      .mockRejectedValueOnce(new Error('Revision changed'))
      .mockResolvedValueOnce({
        ...makeDetail(true),
        plugin: makeReviewPlugin({ review: null }),
      });

    render(<PluginConsentAlerts plugin={plugin} name="Notion" connected={true} focus="review" />);

    expect(
      screen.getByText(
        'Update requests sensitive access (4 changes). Only your approved scope runs until confirmed.',
      ),
    ).toBeInTheDocument();

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Review Notion’s permission changes')).toBeInTheDocument();
    const rows = within(dialog).getAllByRole('listitem');
    expect(rows).toHaveLength(5);
    expect(rows[0]).toHaveTextContent('Use your memory');
    expect(rows[0]).toHaveTextContent('Sensitive');
    expect(rows[1]).toHaveTextContent('Fetch from the web');
    expect(rows[1]).toHaveTextContent('+ any website');
    expect(rows[2]).toHaveTextContent('Its runtime');
    expect(within(rows[2]!).queryByText('Code it runs')).not.toBeInTheDocument();
    expect(rows[3]).toHaveTextContent('Skills');
    expect(rows[4]).toHaveTextContent('Search and read the web');
    expect(rows[4]).toHaveTextContent('Removed');

    const acceptBtn = within(dialog).getByRole('button', { name: 'Accept changes' });
    fireEvent.click(acceptBtn);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Revision changed');

    fireEvent.click(acceptBtn);
    await waitFor(() =>
      expect(mockService.acceptPluginReview).toHaveBeenCalledWith({
        id: 'notion',
        revision: REVISION,
        permissionsHash: HASH,
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('uses the same calm amber notice strip for pending runtime consent requests', () => {
    const askSpy = vi.spyOn(consentStore, 'askConsent').mockImplementation(() => undefined);
    const plugin = makeReviewPlugin({ review: null });
    const request: PluginPermissionsOverview['pending'][number] = {
      id: 'req-1',
      pluginId: 'notion',
      pluginName: 'Notion',
      module: 'net',
      op: 'net.fetch',
      consumer: { kind: 'plugin-runtime', pluginId: 'notion' },
      tier: 'grant',
      purposes: [{ op: 'net.fetch', purpose: 'Fetch pages' }],
      scope: { ops: ['net.fetch'], hosts: ['api.notion.com'] },
      permissionsHash: HASH,
      createdAt: '2026-12-10T00:00:00Z',
      expiresAt: '2026-12-10T00:05:00Z',
    };
    seedOverview(makeOverview([], [request]));

    const { container } = render(
      <PluginConsentAlerts plugin={plugin} name="Notion" connected={true} />,
    );

    const bar = container.querySelector('.plugin-notice-bar[data-tone="amber"]');
    expect(bar).toBeInTheDocument();
    expect(bar).toHaveTextContent('Notion has a permission request waiting for your answer.');
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(askSpy).toHaveBeenCalledWith({ kind: 'pending', request });
    askSpy.mockRestore();
  });

  it('routes the list Review quick action to onReview instead of plain onOpen', () => {
    const onOpen = vi.fn();
    const onReview = vi.fn();
    const noop = vi.fn();
    render(
      <TooltipProvider>
        <ul>
          <ExtensionPluginOpsRow
            plugin={makeReviewPlugin()}
            catalogEntry={undefined}
            attention={{ code: 'review' }}
            availableUpdateVersion={null}
            connected={true}
            busy={false}
            onOpen={onOpen}
            onReview={onReview}
            onEnabled={noop}
            onUpdate={noop}
            onConfigure={noop}
            onUninstall={noop}
            onOpenItem={noop}
            onRequestMcpApproval={noop}
          />
        </ul>
      </TooltipProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(onReview).toHaveBeenCalledTimes(1);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('omits review/engine status duplicates from PluginDiagnostics while keeping real import issues', () => {
    const { rerender, container } = render(
      <PluginDiagnostics
        label="Not imported"
        diagnostics={[
          { level: 'warning', code: 'needs-review', message: 'This version asks for more.' },
          { level: 'error', code: 'engine-mismatch', message: 'Needs API 2.' },
        ]}
      />,
    );
    expect(container).toBeEmptyDOMElement();

    rerender(
      <PluginDiagnostics
        label="Not imported"
        diagnostics={[
          { level: 'warning', code: 'needs-review', message: 'This version asks for more.' },
          {
            level: 'warning',
            code: 'unsupported-component',
            message: 'Skipped hook file.',
            path: 'hooks/demo.json',
          },
        ]}
      />,
    );
    expect(screen.getByText('Not imported')).toBeInTheDocument();
    expect(screen.getByText('Skipped hook file.')).toBeInTheDocument();
    expect(screen.queryByText('This version asks for more.')).not.toBeInTheDocument();
  });
});
