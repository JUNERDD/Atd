import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MarketplaceCatalogEntry, MarketplaceCategory } from '@atd/agent-contracts';
import { ItemContextMenu, ItemMenuItem } from '../../components/item-menu';
import { MarketplaceCard } from './marketplace-card';
import { MarketplaceExplore } from './marketplace-explore';
import { MarketplaceShelf } from './marketplace-shelf';

let catalogPlugins: MarketplaceCatalogEntry[] = [];

vi.mock('./use-marketplace-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./use-marketplace-catalog')>()),
  useMarketplaceCatalog: () => ({
    catalog: {
      version: 1,
      generatedAt: '2026-01-01T00:00:00Z',
      stale: false,
      plugins: catalogPlugins,
    },
    plugins: catalogPlugins,
    loading: false,
    error: null,
    stale: false,
    offline: false,
    refresh: vi.fn(),
  }),
}));

vi.mock('../../components/toast-store', () => ({ showToast: vi.fn(), showErrorToast: vi.fn() }));

function makeEntry(
  category: MarketplaceCategory,
  index: number,
  overrides: Partial<MarketplaceCatalogEntry> = {},
): MarketplaceCatalogEntry {
  const id = `${category}-plugin-${String(index).padStart(3, '0')}`;
  return {
    id,
    version: '1.0.0',
    updated: '2026-01-01',
    tarball: `https://atd.best/plugins/${id}.tgz`,
    integrity: 'sha256-test',
    bytes: 1024,
    engines: { atd: '>=0.1.0' },
    layer: 1,
    category,
    title: { en: `${category} Tool ${index}`, zh: `${category} 工具 ${index}` },
    tagline: { en: `Alpha workflow helper ${index}`, zh: `Alpha 工作流助手 ${index}` },
    summary: { en: `Summary for ${id}`, zh: `${id} 摘要` },
    icon: null,
    setupKind: 'instant',
    featured: false,
    installed: false,
    enabled: false,
    needsConfig: false,
    mcpServerIds: [],
    connectionState: 'none',
    ...overrides,
  };
}

function makeBatch(
  category: MarketplaceCategory,
  count: number,
  featuredCount = 0,
  installedCount = 0,
): MarketplaceCatalogEntry[] {
  return Array.from({ length: count }, (_, index) =>
    makeEntry(category, index + 1, {
      featured: index < featuredCount,
      installed: index < installedCount,
      enabled: index < installedCount,
      connectionState: index < installedCount ? 'ready' : 'none',
    }),
  );
}

function renderExplore(props: Partial<Parameters<typeof MarketplaceExplore>[0]> = {}) {
  return render(
    <MarketplaceExplore
      query=""
      shelf="all"
      hideInstalled={false}
      connected
      onShelfChange={vi.fn()}
      onResetFilters={vi.fn()}
      onClearSearch={vi.fn()}
      onOpenPlugin={vi.fn()}
      onUninstallPlugin={vi.fn().mockResolvedValue(true)}
      {...props}
    />,
  );
}

describe('MarketplaceExplore progressive rendering and lazy menus', () => {
  afterEach(() => {
    catalogPlugins = [];
    vi.clearAllMocks();
  });

  it('snaps batch expansion at 44 remaining and batches at 45 remaining', () => {
    const snapItems = makeBatch('business', 52, 8).map((entry) => ({ entry, match: null }));
    const { rerender } = render(
      <MarketplaceShelf
        title="Business"
        items={snapItems}
        connected
        onOpenPlugin={vi.fn()}
        onUninstall={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: '+ See 44 more' })).toBeInTheDocument();

    const batchItems = makeBatch('business', 53, 8).map((entry) => ({ entry, match: null }));
    rerender(
      <MarketplaceShelf
        title="Business"
        items={batchItems}
        connected
        onOpenPlugin={vi.fn()}
        onUninstall={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: '+ See 32 more (45 left)' })).toBeInTheDocument();
  });

  it('keeps shelves collapsed when hideInstalled is enabled', () => {
    catalogPlugins = [...makeBatch('business', 54, 9, 4), ...makeBatch('developer', 60, 8, 2)];

    renderExplore({ hideInstalled: true });

    const businessShelf = screen.getByRole('region', { name: 'Business' });
    const developerShelf = screen.getByRole('region', { name: 'Developer' });
    expect(within(businessShelf).getAllByRole('listitem')).toHaveLength(6);
    expect(within(developerShelf).getAllByRole('listitem')).toHaveLength(6);
    expect(
      within(businessShelf).getByRole('button', { name: '+ See 44 more' }),
    ).toBeInTheDocument();
    expect(
      within(developerShelf).getByRole('button', { name: '+ See 32 more (52 left)' }),
    ).toBeInTheDocument();
  });

  it('expands large shelves in batches with Show fewer and snaps small remainders', () => {
    catalogPlugins = [
      ...makeBatch('business', 54, 9),
      ...makeBatch('developer', 115, 10),
      ...makeBatch('design', 26, 6),
    ];

    renderExplore();

    const designShelf = screen.getByRole('region', { name: 'Design' });
    expect(within(designShelf).getAllByRole('listitem')).toHaveLength(6);
    fireEvent.click(within(designShelf).getByRole('button', { name: '+ See 20 more' }));
    expect(within(designShelf).getAllByRole('listitem')).toHaveLength(26);
    fireEvent.click(within(designShelf).getByRole('button', { name: 'Show fewer' }));
    expect(within(designShelf).getAllByRole('listitem')).toHaveLength(6);

    const businessShelf = screen.getByRole('region', { name: 'Business' });
    expect(within(businessShelf).getAllByRole('listitem')).toHaveLength(8);
    fireEvent.click(within(businessShelf).getByRole('button', { name: '+ See 32 more (46 left)' }));
    expect(within(businessShelf).getAllByRole('listitem')).toHaveLength(40);
    expect(within(businessShelf).getByRole('button', { name: 'Show fewer' })).toBeInTheDocument();
    fireEvent.click(within(businessShelf).getByRole('button', { name: '+ See 14 more' }));
    expect(within(businessShelf).getAllByRole('listitem')).toHaveLength(54);
    expect(within(businessShelf).queryByRole('button', { name: /\+ See/ })).not.toBeInTheDocument();

    const developerShelf = screen.getByRole('region', { name: 'Developer' });
    expect(within(developerShelf).getAllByRole('listitem')).toHaveLength(8);
    fireEvent.click(
      within(developerShelf).getByRole('button', { name: '+ See 32 more (107 left)' }),
    );
    expect(within(developerShelf).getAllByRole('listitem')).toHaveLength(40);
    fireEvent.click(
      within(developerShelf).getByRole('button', { name: '+ See 32 more (75 left)' }),
    );
    expect(within(developerShelf).getAllByRole('listitem')).toHaveLength(72);
    fireEvent.click(within(developerShelf).getByRole('button', { name: '+ See 43 more' }));
    expect(within(developerShelf).getAllByRole('listitem')).toHaveLength(115);
    fireEvent.click(within(developerShelf).getByRole('button', { name: 'Show fewer' }));
    expect(within(developerShelf).getAllByRole('listitem')).toHaveLength(8);
  });

  it('uses progressive batching for large single-category views and shows small ones in full', () => {
    catalogPlugins = [...makeBatch('developer', 115, 10), ...makeBatch('design', 26, 6)];

    const { rerender } = renderExplore({ shelf: 'design' });
    expect(screen.getAllByRole('listitem')).toHaveLength(26);
    expect(screen.queryByRole('button', { name: /\+ See/ })).not.toBeInTheDocument();

    rerender(
      <MarketplaceExplore
        query=""
        shelf="developer"
        hideInstalled={false}
        connected
        onShelfChange={vi.fn()}
        onResetFilters={vi.fn()}
        onClearSearch={vi.fn()}
        onOpenPlugin={vi.fn()}
        onUninstallPlugin={vi.fn().mockResolvedValue(true)}
      />,
    );
    expect(screen.getAllByRole('listitem')).toHaveLength(32);
    expect(screen.queryByRole('button', { name: 'Show fewer' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '+ See 32 more (83 left)' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(64);
    expect(screen.queryByRole('button', { name: 'Show fewer' })).not.toBeInTheDocument();
  });

  it('caps broad search matches per shelf, reveals all narrow matches, and resets expansion on query change', () => {
    catalogPlugins = [
      ...makeBatch('business', 40, 8),
      ...makeBatch('developer', 40, 8),
      makeEntry('design', 1, {
        title: { en: 'Unique Prisma Studio', zh: 'Unique Prisma Studio' },
      }),
    ];

    const { rerender } = renderExplore({ query: 'Alpha' });
    const businessShelf = screen.getByRole('region', { name: 'Business' });
    const developerShelf = screen.getByRole('region', { name: 'Developer' });
    expect(within(businessShelf).getAllByRole('listitem')).toHaveLength(6);
    expect(within(developerShelf).getAllByRole('listitem')).toHaveLength(6);

    fireEvent.click(within(businessShelf).getByRole('button', { name: '+ See 34 more' }));
    expect(within(businessShelf).getAllByRole('listitem')).toHaveLength(40);

    // Changing the query resets per-shelf expansion without remounting the page.
    rerender(
      <MarketplaceExplore
        query="Alpha workflow"
        shelf="all"
        hideInstalled={false}
        connected
        onShelfChange={vi.fn()}
        onResetFilters={vi.fn()}
        onClearSearch={vi.fn()}
        onOpenPlugin={vi.fn()}
        onUninstallPlugin={vi.fn().mockResolvedValue(true)}
      />,
    );
    expect(
      within(screen.getByRole('region', { name: 'Business' })).getAllByRole('listitem'),
    ).toHaveLength(6);

    // Narrow search (<= 48 total matches) shows all matches immediately.
    rerender(
      <MarketplaceExplore
        query="Unique Prisma"
        shelf="all"
        hideInstalled={false}
        connected
        onShelfChange={vi.fn()}
        onResetFilters={vi.fn()}
        onClearSearch={vi.fn()}
        onOpenPlugin={vi.fn()}
        onUninstallPlugin={vi.fn().mockResolvedValue(true)}
      />,
    );
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent('Unique Prisma Studio');
  });

  it('defers calling a lazy ItemContextMenu factory until right-click', () => {
    const onSelect = vi.fn();
    const buildMenu = vi.fn(() => <ItemMenuItem onSelect={onSelect}>Inspect</ItemMenuItem>);

    render(
      <ItemContextMenu menu={buildMenu}>
        <div>Card target</div>
      </ItemContextMenu>,
    );

    expect(buildMenu).not.toHaveBeenCalled();
    fireEvent.contextMenu(screen.getByText('Card target'));
    expect(buildMenu).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Inspect' }));
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('lazily mounts context and dropdown menus and sets lazy async attributes on brand images', () => {
    const onOpenPlugin = vi.fn();
    const onUninstall = vi.fn();
    const entry = makeEntry('developer', 1, {
      icon: 'cloudflare',
      installed: true,
      enabled: true,
      connectionState: 'ready',
    });

    const { container } = render(
      <ul>
        <MarketplaceCard
          entry={entry}
          connected
          onOpenPlugin={onOpenPlugin}
          onUninstall={onUninstall}
        />
      </ul>,
    );

    const img = container.querySelector('img');
    expect(img).not.toBeNull();
    expect(img).toHaveAttribute('loading', 'lazy');
    expect(img).toHaveAttribute('decoding', 'async');

    // Neither context nor dropdown menu content is mounted at rest.
    expect(screen.queryByText('Copy plugin link')).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="context-menu-content"]')).toBeNull();
    expect(document.querySelector('[data-slot="dropdown-menu-content"]')).toBeNull();

    // Right-clicking mounts and opens the context menu immediately.
    const card = container.querySelector('.extension-store-card')!;
    fireEvent.contextMenu(card);
    expect(screen.getByRole('menuitem', { name: 'View details' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Copy plugin link' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Uninstall' }));
    expect(onUninstall).toHaveBeenCalledWith(entry.id, 'developer Tool 1');

    // Opening the installed card's More dropdown mounts its menu and runs actions.
    const moreButton = screen.getByRole('button', {
      name: 'Installed, more actions for developer Tool 1',
    });
    fireEvent.pointerDown(moreButton, { button: 0, ctrlKey: false });
    fireEvent.click(moreButton);
    const detailsItem = screen.getByRole('menuitem', { name: 'View details' });
    fireEvent.click(detailsItem);
    expect(onOpenPlugin).toHaveBeenCalledWith(entry.id);
  });
});
