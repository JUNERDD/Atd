import type { PluginCategory } from './plugins-market-schema.ts';
import type { PluginEntry } from './plugins-schema.ts';

/** Shared by the route table, the prerendered catalog and the interactive list. */
export const PLUGIN_SHELVES = [
  'all',
  'business',
  'developer',
  'data',
  'productivity',
  'design',
  'science',
  'safety',
  'appearance',
] as const satisfies readonly ('all' | PluginCategory)[];
export type PluginShelf = (typeof PLUGIN_SHELVES)[number];
export type ListingEntry = Pick<PluginEntry, 'slug' | 'category' | 'featured' | 'shelfFeatured'>;

const BATCH_SIZE = 24;
export interface PluginListing {
  shelf: PluginShelf;
  number: number;
}

export function listingPage(shelf: PluginShelf, number = 1): 'plugins' | `plugins/${string}` {
  const base = shelf === 'all' ? 'plugins' : (`plugins/category/${shelf}` as const);
  return number === 1 ? base : `${base}/page/${number}`;
}

/** Only the generated routes resolve. A single segment under /plugins belongs to a plugin. */
export function pluginListingOf(page: string): PluginListing | null {
  if (page === 'plugins') return { shelf: 'all', number: 1 };
  const match = /^plugins(?:\/category\/([a-z-]+))?(?:\/page\/([1-9]\d*))?$/.exec(page);
  if (!match) return null;
  const shelf = PLUGIN_SHELVES.find((item) => item === (match[1] ?? 'all'));
  const number = Number(match[2] ?? 1);
  if (!shelf || !Number.isSafeInteger(number) || listingPage(shelf, number) !== page) return null;
  return { shelf, number };
}

/** All has a separate featured card. A category includes that plugin in its regular grid. */
function gridEntries<T extends ListingEntry>(plugins: readonly T[], shelf: PluginShelf): T[] {
  const matching = plugins.filter((p) => (shelf === 'all' ? !p.featured : p.category === shelf));
  if (matching.length <= BATCH_SIZE) return matching;
  return [...matching.filter((p) => p.shelfFeatured), ...matching.filter((p) => !p.shelfFeatured)];
}

export function pluginListingPages(plugins: readonly ListingEntry[]) {
  return PLUGIN_SHELVES.flatMap((shelf) => {
    const count = gridEntries(plugins, shelf).length;
    const length = Math.max(shelf === 'all' ? 1 : 0, Math.ceil(count / BATCH_SIZE));
    return Array.from({ length }, (_, i) => listingPage(shelf, i + 1));
  });
}

/** The initial batch also supplies this URL's ItemList and last-modified date. */
export function pluginBatch<T extends ListingEntry>(
  plugins: readonly T[],
  { shelf, number }: PluginListing,
  extraBatches = 0,
) {
  const matching = gridEntries(plugins, shelf);
  const featured = shelf === 'all' && number === 1 ? plugins.find((p) => p.featured) : undefined;
  const through = number + extraBatches;
  const cards = matching.slice((number - 1) * BATCH_SIZE, through * BATCH_SIZE);
  return {
    featured,
    cards,
    entries: featured ? [featured, ...cards] : cards,
    total: shelf === 'all' ? plugins.length : matching.length,
    next: matching.length > through * BATCH_SIZE ? listingPage(shelf, through + 1) : null,
  };
}
