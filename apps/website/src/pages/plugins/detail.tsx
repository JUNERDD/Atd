import { ArrowRight, ChevronLeft } from 'lucide-react';
import { Link } from 'react-router';
import { plugins } from 'virtual:atd-plugins';
import type { PluginDetail } from '../../content/plugins-schema';
import { useCopy, useLang } from '../../i18n/lang';
import { pagePath } from '../../i18n/routes';
import { pluginsCopy } from './copy';
import { PluginInstallBar } from './install-bar';
import { PluginPermissionsPanel } from './permissions-panel';
import { PluginsSearchProvider } from './search/plugins-search';
import '../blog/blog.css';
import './plugins.css';

/**
 * One plugin's detail page (`/plugins/<slug>`, `/zh/plugins/<slug>`): back link, header readout,
 * One-Click Install bar with fallback, overview, highlights, transparent Review & Permissions
 * panel, and closing navigation.
 */
export function PluginDetailPage({ slug, detail }: { slug: string; detail: PluginDetail }) {
  const t = useCopy(pluginsCopy);
  const lang = useLang();
  const hub = pagePath(lang, 'plugins');
  const entry = plugins.find((candidate) => candidate.slug === slug);

  const back = (
    <div className="post__bar">
      <Link className="btn-plain post__back" to={hub} aria-label={t.back}>
        <ChevronLeft aria-hidden="true" />
        {t.title}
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

  const hubCopy = entry.copy[lang];
  const detailCopy = detail.copy[lang];

  return (
    <PluginsSearchProvider>
      <article className="post plugin-detail plate" aria-labelledby="plugin-detail-title">
        <div className="post__inner plugin-detail__inner container">
          {back}

          <header className="post__hero plugin-detail__hero" data-reveal-group="">
            <p className="post__release readout" data-reveal="decode">
              {t.categoryNames[entry.category]} · v{entry.version} · {t.layerShort(entry.layer)}
            </p>
            <h1
              id="plugin-detail-title"
              className="post__title"
              data-reveal="rise"
              data-reveal-delay="80"
            >
              {hubCopy.title}
            </h1>
            <p className="post__summary" data-reveal="fade" data-reveal-delay="160">
              {hubCopy.summary}
            </p>
            <p className="legend plugin-detail__reqs" data-reveal="fade" data-reveal-delay="220">
              {t.requirements(entry.engines.atd, hubCopy.updatedLabel)}
              {detail.license ? ` · ${detail.license}` : ''}
            </p>
            <div className="plugin-detail__install" data-reveal="fade" data-reveal-delay="280">
              <PluginInstallBar slug={entry.slug} />
            </div>
          </header>

          <div className="plugin-detail__content">
            <section
              id="overview"
              className="post__section plugin-section"
              aria-labelledby="plugin-overview-title"
              data-reveal="rise"
            >
              <div className="post__copy">
                <h2 id="plugin-overview-title" className="post__heading">
                  {t.overview}
                </h2>
                {detailCopy.overview.map((paragraph, index) => (
                  <p key={index} className="post__text">
                    {paragraph}
                  </p>
                ))}
              </div>
            </section>

            <section
              id="highlights"
              className="post__section plugin-section"
              aria-labelledby="plugin-highlights-title"
              data-reveal="rise"
            >
              <div className="post__copy">
                <h2 id="plugin-highlights-title" className="post__heading">
                  {t.highlights}
                </h2>
                <ul className="post__list">
                  {detailCopy.highlights.map((item, index) => (
                    <li key={index}>{item}</li>
                  ))}
                </ul>
              </div>
            </section>

            <PluginPermissionsPanel entry={entry} review={detail.review} />
          </div>

          <footer className="post__end">
            <p className="post__end-release readout">
              v{entry.version} · {t.layerShort(entry.layer)}
            </p>
            <div className="post__actions">
              <Link className="btn-bordered" to={hub}>
                {t.allPlugins}
              </Link>
              <Link className="btn-plain" to={pagePath(lang, 'docs/plugins')}>
                {t.buildLink}
                <ArrowRight aria-hidden="true" />
              </Link>
            </div>
          </footer>
        </div>
      </article>
    </PluginsSearchProvider>
  );
}
