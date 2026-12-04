import { ArrowRight } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { plugins } from 'virtual:atd-plugins';
import { useCopy, useLang } from '../../i18n/lang';
import { pagePath } from '../../i18n/routes';
import {
  formatComponentCount,
  PLUGIN_FILTER_CATEGORIES,
  PLUGIN_FILTER_LAYERS,
  pluginsCopy,
  type PluginFilterCategory,
  type PluginFilterLayer,
} from './copy';
import { PluginsSearchProvider, PluginsSearchTrigger } from './search/plugins-search';
import '../blog/blog.css';
import './plugins.css';

/**
 * The plugins marketplace hub (`/plugins`, `/zh/plugins`): centered dot-lit heading and lede,
 * search key (`⌘K` / `/`), monochrome category and layer filter chips, opaque `--ink-2` plugin
 * cards linking to each plugin's detail page, and a closing CTA into `/docs/plugins`.
 */
export function PluginsHub() {
  const t = useCopy(pluginsCopy);
  const lang = useLang();
  const [category, setCategory] = useState<PluginFilterCategory>('all');
  const [layer, setLayer] = useState<PluginFilterLayer>('all');

  const presentLayers = new Set(plugins.map((plugin) => plugin.layer));
  const visibleLayers = PLUGIN_FILTER_LAYERS.filter(
    (item) => item === 'all' || presentLayers.has(item),
  );
  const filtered = plugins.filter(
    (plugin) =>
      (category === 'all' || plugin.category === category) &&
      (layer === 'all' || plugin.layer === layer),
  );

  return (
    <PluginsSearchProvider>
      <section className="blog plugins-hub plate" aria-labelledby="plugins-hub-title">
        <div className="blog__inner container">
          <header className="blog__intro" data-reveal-group="">
            <h1
              id="plugins-hub-title"
              className="blog__title dot-text"
              data-reveal="rise"
              data-reveal-delay="80"
            >
              {t.title}
            </h1>
            <p className="blog__lede" data-reveal="fade" data-reveal-delay="200">
              {t.lede}
            </p>
            <div className="plugins-hub__search" data-reveal="fade" data-reveal-delay="280">
              <PluginsSearchTrigger />
            </div>
          </header>

          <div className="plugins-hub__controls" data-reveal="fade">
            <fieldset className="plugins-filters">
              <legend className="sr-only">{t.filterCategoriesLabel}</legend>
              {PLUGIN_FILTER_CATEGORIES.map((item) => (
                <button
                  key={item}
                  type="button"
                  className="plugin-filter-chip"
                  aria-pressed={category === item}
                  onClick={() => setCategory(item)}
                >
                  {t.categories[item]}
                </button>
              ))}
            </fieldset>
            <fieldset className="plugins-filters">
              <legend className="sr-only">{t.filterLayersLabel}</legend>
              {visibleLayers.map((item) => (
                <button
                  key={String(item)}
                  type="button"
                  className="plugin-filter-chip"
                  data-kind="layer"
                  aria-pressed={layer === item}
                  onClick={() => setLayer(item)}
                >
                  {item === 'all' ? t.allLayers : t.layerLabel[item]}
                </button>
              ))}
            </fieldset>
          </div>

          {filtered.length === 0 ? (
            <div className="card plugins-empty">
              <p className="plugins-empty__text">{t.emptyFilter}</p>
              <button
                type="button"
                className="btn-bordered"
                onClick={() => {
                  setCategory('all');
                  setLayer('all');
                }}
              >
                {t.resetFilters}
              </button>
            </div>
          ) : (
            <ul className="plugins-hub__grid">
              {filtered.map((plugin) => {
                const copy = plugin.copy[lang];
                return (
                  <li key={plugin.slug} className="plugins-hub__item" data-reveal="rise">
                    <Link
                      className="card pressable blog-card plugin-card"
                      to={pagePath(lang, `plugins/${plugin.slug}`)}
                    >
                      <div className="plugin-card__meta">
                        <span className="readout plugin-card__readout">
                          v{plugin.version} · {t.layerShort(plugin.layer)}
                        </span>
                        <span className="legend">{t.categoryNames[plugin.category]}</span>
                      </div>
                      <h2 className="plugin-card__title">{copy.title}</h2>
                      <p className="blog-card__summary plugin-card__summary">{copy.summary}</p>
                      <ul className="plugin-card__chips" aria-label={t.review.contents}>
                        {plugin.componentCounts.map((item) => (
                          <li key={item.kind} className="plugin-count-chip">
                            {formatComponentCount(lang, item.kind, item.count)}
                          </li>
                        ))}
                      </ul>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}

          <aside
            className="card plugins-cta"
            aria-labelledby="plugins-cta-title"
            data-reveal="fade"
          >
            <div className="plugins-cta__copy">
              <h2 id="plugins-cta-title" className="plugins-cta__title">
                {t.buildHeading}
              </h2>
              <p className="plugins-cta__lede">{t.buildLede}</p>
            </div>
            <Link className="btn-bordered plugins-cta__action" to={pagePath(lang, 'docs/plugins')}>
              {t.buildLink}
              <ArrowRight aria-hidden="true" />
            </Link>
          </aside>
        </div>
      </section>
    </PluginsSearchProvider>
  );
}
