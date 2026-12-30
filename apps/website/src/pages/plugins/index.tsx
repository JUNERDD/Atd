import { useState } from 'react';
import { Link } from 'react-router';
import { plugins } from 'virtual:atd-plugins';
import { listingPage, pluginBatch, pluginListingOf } from '../../content/plugin-listing';
import { useCopy } from '../../i18n/lang';
import { pagePath } from '../../i18n/routes';
import { usePage } from '../../i18n/use-page';
import { pluginsCopy } from './copy';
import { FeaturedPlugin } from './featured';
import { BuildCta, InstallSteps, ShelfFilter } from './hub-sections';
import { PluginCard } from './plugin-card';
import { PluginsSearchProvider, PluginsSearchTrigger } from './search/plugins-search';
import '../blog/blog.css';
import './plugins.css';

/**
 * The route selects the shelf and starting batch. Ordinary Load more clicks extend it in place,
 * while following the href directly opens just the next batch.
 */
export function PluginsHub() {
  const t = useCopy(pluginsCopy);
  const { page, lang } = usePage();
  const [extraBatches, setExtraBatches] = useState(0);
  const listing = pluginListingOf(page);
  if (!listing) throw new Error(`No plugin listing for ${page}.`);
  const { shelf, number } = listing;
  const { featured, cards, entries, total, next } = pluginBatch(plugins, listing, extraBatches);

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
                <ShelfFilter shelf={shelf} />
              </div>
              {featured ? (
                <div className="plugins-hub__featured">
                  <FeaturedPlugin plugin={featured} />
                </div>
              ) : null}
              <h2 className="sr-only" aria-live="polite" aria-atomic="true">
                {t.showing(
                  shelf === 'all' ? t.allPlugins : t.shelves[shelf],
                  entries.length,
                  total,
                )}
              </h2>
              {cards.length === 0 ? (
                <p className="card plugins-hub__empty">{t.emptyShelf}</p>
              ) : (
                <ul className="plugins-hub__grid">
                  {cards.map((plugin) => (
                    <li key={plugin.slug} className="plugins-hub__item" data-reveal="rise">
                      <PluginCard plugin={plugin} level="h3" />
                    </li>
                  ))}
                </ul>
              )}
              {number > 1 || next ? (
                <div className="plugins-hub__more" data-reveal="fade">
                  {number > 1 ? (
                    <Link
                      className="btn-plain btn-large"
                      rel="prev"
                      to={pagePath(lang, listingPage(shelf, number - 1))}
                    >
                      {t.previousPage}
                    </Link>
                  ) : null}
                  {next ? (
                    <a
                      className="btn-bordered btn-large"
                      rel="next"
                      href={pagePath(lang, next)}
                      onClick={(event) => {
                        if (
                          event.button !== 0 ||
                          event.metaKey ||
                          event.ctrlKey ||
                          event.shiftKey ||
                          event.altKey
                        )
                          return;
                        event.preventDefault();
                        setExtraBatches(extraBatches + 1);
                      }}
                    >
                      {t.loadMore}
                    </a>
                  ) : null}
                </div>
              ) : null}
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
