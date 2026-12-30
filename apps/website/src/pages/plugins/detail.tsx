import { ArrowRight, ChevronLeft } from 'lucide-react';
import { Link } from 'react-router';
import { plugins } from 'virtual:atd-plugins';
import type { PluginDetail, PluginEntry } from '../../content/plugins-schema';
import { useCopy, useLang } from '../../i18n/lang';
import { pagePath } from '../../i18n/routes';
import { pluginsCopy } from './copy';
import { detailCopy } from './detail-copy';
import { PluginHero } from './detail-hero';
import { PlacesSection } from './places-section';
import { PluginCard } from './plugin-card';
import { PrivacySection } from './privacy-section';
import { PluginsSearchProvider } from './search/plugins-search';
import { SettingsSection } from './settings-section';
import '../blog/blog.css';
import './plugins.css';
import './detail.css';

const MORE_PLUGINS = 3;

/** Start after this card and wrap around, so every plugin has a neighbor linking back to it. */
function morePlugins(entry: PluginEntry): PluginEntry[] {
  const index = plugins.indexOf(entry);
  const others = [...plugins.slice(index + 1), ...plugins.slice(0, index)];
  return [
    ...others.filter((plugin) => plugin.category === entry.category),
    ...others.filter((plugin) => plugin.category !== entry.category),
  ].slice(0, MORE_PLUGINS);
}

/** What you can do: the overview, then each use the plugin's page names. */
function UsesSection({ detail }: { detail: PluginDetail }) {
  const d = useCopy(detailCopy);
  const copy = detail.copy[useLang()];
  return (
    <section
      id="uses"
      className="plugin-section"
      aria-labelledby="plugin-uses-title"
      data-reveal-group=""
    >
      <header className="plugin-section__intro">
        <h2 id="plugin-uses-title" className="plugin-section__heading" data-reveal="rise">
          {d.usesHeading}
        </h2>
        {copy.overview.map((paragraph, index) => (
          <p key={index} className="plugin-section__lede" data-reveal="fade">
            {paragraph}
          </p>
        ))}
      </header>
      <ul className="plugin-uses">
        {copy.uses.map((use, index) => (
          <li key={use.title} className="card plugin-use" data-reveal="rise">
            <span className="plugin-use__number readout" aria-hidden="true">
              {String(index + 1).padStart(2, '0')}
            </span>
            <h3 className="plugin-use__title">{use.title}</h3>
            <p className="plugin-use__text">{use.text}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * One plugin's page (`/plugins/<slug>`, `/zh/plugins/<slug>`): back to the hub; the hero with
 * Install in Atd and the demo; what you can do; where it shows up; its settings (when it has any);
 * privacy and permissions with the technical details; more plugins; and the way on.
 */
export function PluginDetailPage({ slug, detail }: { slug: string; detail: PluginDetail }) {
  const t = useCopy(pluginsCopy);
  const d = useCopy(detailCopy);
  const lang = useLang();
  const hub = pagePath(lang, 'plugins');
  const entry = plugins.find((candidate) => candidate.slug === slug);

  const back = (
    <div className="post__bar">
      <Link className="btn-plain post__back" to={hub} aria-label={t.back}>
        <ChevronLeft aria-hidden="true" />
        {t.allPlugins}
      </Link>
    </div>
  );

  if (!entry) {
    return (
      <article className="post plugin-detail plate" aria-labelledby="plugin-detail-title">
        <div className="post__inner container">
          {back}
          <h1 id="plugin-detail-title" className="post__summary">
            {t.missing}
          </h1>
        </div>
      </article>
    );
  }

  const more = morePlugins(entry);
  return (
    <PluginsSearchProvider>
      <article className="post plugin-detail plate" aria-labelledby="plugin-detail-title">
        <div className="post__inner plugin-detail__inner container">
          {back}
          <PluginHero entry={entry} detail={detail} />
          <div className="plugin-detail__sections">
            <UsesSection detail={detail} />
            {detail.places.length > 0 ? <PlacesSection places={detail.places} /> : null}
            {detail.settings.length > 0 ? <SettingsSection settings={detail.settings} /> : null}
            <PrivacySection entry={entry} detail={detail} />
            {more.length > 0 ? (
              <section
                id="more"
                className="plugin-section"
                aria-labelledby="plugin-more-title"
                data-reveal-group=""
              >
                <h2 id="plugin-more-title" className="plugin-section__heading" data-reveal="rise">
                  {d.moreHeading}
                </h2>
                <ul className="plugins-hub__grid">
                  {more.map((plugin) => (
                    <li key={plugin.slug} className="plugins-hub__item" data-reveal="rise">
                      <PluginCard plugin={plugin} level="h3" />
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </div>
          <footer className="post__end plugin-detail__end">
            <p className="plugin-detail__end-title dot-text">{d.endTitle}</p>
            <div className="post__actions">
              <Link className="btn-bordered" to={hub}>
                {t.allPlugins}
              </Link>
              <Link className="btn-plain" to={pagePath(lang, 'docs/plugins')}>
                {t.buildHeading}
                <ArrowRight aria-hidden="true" />
              </Link>
            </div>
          </footer>
        </div>
      </article>
    </PluginsSearchProvider>
  );
}
