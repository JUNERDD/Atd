import { ArrowRight } from 'lucide-react';
import { Link } from 'react-router';
import { useCopy, useLang } from '../../i18n/lang';
import { pagePath } from '../../i18n/routes';
import { PLUGIN_SHELVES, pluginsCopy, type PluginShelf } from './copy';

/**
 * The shelves: one row of toggle buttons with each shelf's count. An empty shelf stays in the row,
 * disabled, so the row never shifts as plugins arrive. The polite status line says what shows.
 */
export function ShelfFilter({
  shelf,
  counts,
  onChange,
}: {
  shelf: PluginShelf;
  counts: Readonly<Record<PluginShelf, number>>;
  onChange: (shelf: PluginShelf) => void;
}) {
  const t = useCopy(pluginsCopy);
  const status = t.showing(counts[shelf], shelf === 'all' ? null : t.shelves[shelf]);
  return (
    <div className="plugin-shelves-bar">
      <fieldset className="plugin-shelves">
        <legend className="sr-only">{t.shelvesLabel}</legend>
        {PLUGIN_SHELVES.map((item) => (
          <button
            key={item}
            type="button"
            className="plugin-shelf"
            aria-pressed={shelf === item}
            disabled={item !== 'all' && counts[item] === 0}
            onClick={() => onChange(item)}
          >
            <span>{t.shelves[item]}</span>
            <span className="plugin-shelf__count">{counts[item]}</span>
          </button>
        ))}
      </fieldset>
      <p className="sr-only" aria-live="polite">
        {status}
      </p>
    </div>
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
