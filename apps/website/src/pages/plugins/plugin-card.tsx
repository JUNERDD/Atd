import { ShieldCheck } from 'lucide-react';
import { Link } from 'react-router';
import { demos } from 'virtual:atd-plugin-demos';
import type { PluginEntry } from '../../content/plugins-schema';
import { useCopy, useLang } from '../../i18n/lang';
import { pagePath } from '../../i18n/routes';
import { pluginsCopy } from './copy';
import { DemoScene } from './scene/demo-scene';
import { ThemeSwatches } from './themes/theme-preview';
import { trustLine } from './trust';

/** A card's picture of the plugin: its demo set small, or its themes' swatches. */
export function CardPreview({ plugin }: { plugin: PluginEntry }) {
  const lang = useLang();
  const demo = Object.hasOwn(demos, plugin.slug) ? demos[plugin.slug]?.[lang] : null;
  const title = plugin.copy[lang].title;
  if (demo) return <DemoScene demo={demo} variant="compact" plugin={title} />;
  if (plugin.themes.length > 0) return <ThemeSwatches themes={plugin.themes} plugin={title} />;
  return null;
}

/** Where a plugin shows up in Atd, by the places' short names. */
export function PlacesList({ plugin }: { plugin: PluginEntry }) {
  const t = useCopy(pluginsCopy);
  return (
    <ul className="plugin-places">
      {plugin.places.map((place) => (
        <li key={place} className="plugin-places__item">
          {t.places[place]}
        </li>
      ))}
    </ul>
  );
}

/** What a plugin asks for and where it connects, in one line. */
export function TrustLine({ plugin }: { plugin: PluginEntry }) {
  const lang = useLang();
  return (
    <p className="plugin-trust">
      <ShieldCheck className="plugin-trust__icon" aria-hidden="true" />
      {trustLine(plugin.trust, lang)}
    </p>
  );
}

/**
 * One plugin on the hub and under More plugins: its preview, shelf, title (the card's one link,
 * whose target covers the card), tagline, the places it shows up in and its trust summary.
 */
export function PluginCard({ plugin, level }: { plugin: PluginEntry; level: 'h2' | 'h3' }) {
  const t = useCopy(pluginsCopy);
  const lang = useLang();
  const copy = plugin.copy[lang];
  const Heading = level;
  return (
    <article className="card plugin-card">
      <div className="plugin-card__preview display">
        <CardPreview plugin={plugin} />
      </div>
      <div className="plugin-card__body">
        <p className="legend">{t.categoryNames[plugin.category]}</p>
        <Heading className="plugin-card__title">
          <Link className="card__link" to={pagePath(lang, `plugins/${plugin.slug}`)}>
            {copy.title}
          </Link>
        </Heading>
        <p className="plugin-card__tagline">{copy.tagline}</p>
        <div className="plugin-card__places">
          <p className="legend">{t.showsUpIn}</p>
          <PlacesList plugin={plugin} />
        </div>
        <TrustLine plugin={plugin} />
      </div>
    </article>
  );
}
