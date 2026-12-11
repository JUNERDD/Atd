import { useState } from 'react';
import { plugins } from 'virtual:atd-plugins';
import type { PluginEntry } from '../../content/plugins-schema';
import { useCopy } from '../../i18n/lang';
import { PLUGIN_SHELVES, pluginsCopy, type PluginShelf } from './copy';
import { FeaturedPlugin } from './featured';
import { BuildCta, InstallSteps, ShelfFilter } from './hub-sections';
import { PluginCard } from './plugin-card';
import { PluginsSearchProvider, PluginsSearchTrigger } from './search/plugins-search';
import '../blog/blog.css';
import './plugins.css';

const HUB_BATCH_SIZE = 24;

const shelfCounts = (list: readonly PluginEntry[]) =>
  Object.fromEntries(
    PLUGIN_SHELVES.map((shelf) => [
      shelf,
      shelf === 'all' ? list.length : list.filter((plugin) => plugin.category === shelf).length,
    ]),
  ) as Record<PluginShelf, number>;

function browseOrder(matching: readonly PluginEntry[]): readonly PluginEntry[] {
  if (matching.length <= HUB_BATCH_SIZE) return matching;
  return [
    ...matching.filter((plugin) => plugin.shelfFeatured),
    ...matching.filter((plugin) => !plugin.shelfFeatured),
  ];
}

/**
 * The plugins hub (`/plugins`, `/zh/plugins`): the dot-lit heading, a plain lede and the search key
 * (`⌘K` / `/`); the shelves; the featured plugin with its live demo and install action; the
 * filtered list; how installing works; and the call to build your own.
 *
 * Load more appends a batch in the shelf's browsing order. All shows the featured plugin in its
 * own card and leaves it out of the grid; a shelf shows it with the rest.
 */
export function PluginsHub() {
  const t = useCopy(pluginsCopy);
  const [shelf, setShelf] = useState<PluginShelf>('all');
  const [visibleCount, setVisibleCount] = useState(HUB_BATCH_SIZE);
  const featured = plugins.find((plugin) => plugin.featured) ?? null;
  const counts = shelfCounts(plugins);
  const matching =
    shelf === 'all'
      ? plugins.filter((plugin) => plugin !== featured)
      : plugins.filter((plugin) => plugin.category === shelf);
  const visible = browseOrder(matching).slice(0, visibleCount);
  const hasMore = visible.length < matching.length;
  const selectShelf = (next: PluginShelf) => {
    setShelf(next);
    setVisibleCount(HUB_BATCH_SIZE);
  };

  return (
    <PluginsSearchProvider>
      <section className="blog plugins-hub plate" aria-labelledby="plugins-hub-title">
        <div className="blog__inner plugins-hub__inner container">
          <header className="blog__intro" data-reveal-group="" data-reveal-lead="">
            <h1
              id="plugins-hub-title"
              className="blog__title dot-text"
              data-reveal="rise"
              data-reveal-delay="80"
            >
              {t.title}
            </h1>
            <p className="blog__lede plugins-hub__lede" data-reveal="fade" data-reveal-delay="200">
              {t.lede}
            </p>
            <div className="plugins-hub__search" data-reveal="fade" data-reveal-delay="280">
              <PluginsSearchTrigger />
            </div>
          </header>

          {plugins.length === 0 ? (
            <p className="card plugins-hub__empty">{t.noPlugins}</p>
          ) : (
            <div className="plugins-hub__catalog">
              <div data-reveal="fade">
                <ShelfFilter shelf={shelf} counts={counts} onChange={selectShelf} />
              </div>
              {featured ? (
                <div className="plugins-hub__featured" hidden={shelf !== 'all'}>
                  <FeaturedPlugin plugin={featured} />
                </div>
              ) : null}
              <h2 className="sr-only">{shelf === 'all' ? t.allPlugins : t.shelves[shelf]}</h2>
              {visible.length === 0 ? (
                <p className="card plugins-hub__empty">{t.emptyShelf}</p>
              ) : (
                <ul className="plugins-hub__grid">
                  {visible.map((plugin) => (
                    <li key={plugin.slug} className="plugins-hub__item" data-reveal="rise">
                      <PluginCard plugin={plugin} level="h3" />
                    </li>
                  ))}
                </ul>
              )}
              <div className="plugins-hub__more" data-reveal="fade" hidden={!hasMore}>
                <button
                  type="button"
                  className="btn-bordered btn-large"
                  onClick={() => setVisibleCount((count) => count + HUB_BATCH_SIZE)}
                >
                  {t.loadMore}
                </button>
              </div>
            </div>
          )}

          <div className="plugins-hub__guides">
            <InstallSteps />
            <BuildCta />
          </div>
        </div>
      </section>
    </PluginsSearchProvider>
  );
}
