import { ArrowRight } from 'lucide-react';
import { Link } from 'react-router';
import { plugins } from 'virtual:atd-plugins';
import { listingPage, PLUGIN_SHELVES, type PluginShelf } from '../../content/plugin-listing';
import { useCopy, useLang } from '../../i18n/lang';
import { pagePath } from '../../i18n/routes';
import { pluginsCopy } from './copy';

const shelves = PLUGIN_SHELVES.map((item) => ({
  item,
  count: item === 'all' ? plugins.length : plugins.filter((p) => p.category === item).length,
}));

/** Switching categories opens the first batch at the current scroll position. */
export function ShelfFilter({ shelf }: { shelf: PluginShelf }) {
  const t = useCopy(pluginsCopy);
  const lang = useLang();
  return (
    <nav className="plugin-shelves" aria-label={t.shelvesLabel}>
      {shelves.map(({ item, count }) => {
        const label = (
          <>
            <span>{t.shelves[item]}</span>
            <span className="plugin-shelf__count">{count}</span>
          </>
        );
        return count === 0 ? (
          <button key={item} type="button" className="plugin-shelf" disabled>
            {label}
          </button>
        ) : (
          <Link
            key={item}
            className="plugin-shelf"
            aria-current={shelf === item ? 'true' : undefined}
            to={pagePath(lang, listingPage(item))}
            preventScrollReset
          >
            {label}
          </Link>
        );
      })}
    </nav>
  );
}

/** How installing works, in three steps, and why it is safe to try. */
export function InstallSteps() {
  const t = useCopy(pluginsCopy);
  return (
    <section className="plugins-steps" aria-labelledby="plugins-steps-title">
      <header className="plugins-steps__intro" data-reveal-group="" data-reveal-lead="">
        <h2 id="plugins-steps-title" className="plugins-steps__title" data-reveal="rise">
          {t.installHeading}
        </h2>
        <p className="plugins-steps__lede" data-reveal="fade">
          {t.installLede}
        </p>
      </header>
      <ol className="plugins-steps__list" data-reveal-group="" data-reveal-lead="">
        {t.installSteps.map((step, index) => (
          <li key={step.title} className="card plugins-step" data-reveal="rise">
            <span className="plugins-step__number readout" aria-hidden="true">
              {String(index + 1).padStart(2, '0')}
            </span>
            <h3 className="plugins-step__title">{step.title}</h3>
            <p className="plugins-step__text">{step.text}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** The closing call to build a plugin, into the plugin docs. */
export function BuildCta() {
  const t = useCopy(pluginsCopy);
  const lang = useLang();
  return (
    <aside className="card plugins-cta" aria-labelledby="plugins-cta-title" data-reveal="rise">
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
  );
}
