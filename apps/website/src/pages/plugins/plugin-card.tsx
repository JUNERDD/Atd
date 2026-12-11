import { ShieldCheck } from 'lucide-react';
import { Link } from 'react-router';
import type { PluginEntry } from '../../content/plugins-schema';
import { useCopy, useLang } from '../../i18n/lang';
import { pagePath } from '../../i18n/routes';
import { pluginsCopy } from './copy';
import { PluginPreviewMark } from './plugin-preview-mark';
import { trustLine } from './trust';

/** The adjacent title supplies the accessible name for a brand-only cover. */
export function PluginBrandPreview({ icon, title }: { icon: string | null; title: string }) {
  return (
    <div className="plugin-card__preview">
      <PluginPreviewMark icon={icon} title={title} />
    </div>
  );
}

/** Where a plugin shows up in Atd, by the places' short names. */
export function PlacesList({ plugin }: { plugin: PluginEntry }) {
  const t = useCopy(pluginsCopy);
  return (
    <ul className="plugin-places" aria-label={t.showsUpIn}>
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

/** A catalog or related-plugin card. The title link covers the entire card. */
export function PluginCard({ plugin, level }: { plugin: PluginEntry; level: 'h2' | 'h3' }) {
  const t = useCopy(pluginsCopy);
  const lang = useLang();
  const copy = plugin.copy[lang];
  const Heading = level;
  return (
    <article className="card plugin-card">
      <PluginBrandPreview icon={plugin.icon} title={copy.title} />
      <div className="plugin-card__body">
        <p className="legend">{t.categoryNames[plugin.category]}</p>
        <Heading className="plugin-card__title">
          <Link className="card__link" to={pagePath(lang, `plugins/${plugin.slug}`)}>
            {copy.title}
          </Link>
        </Heading>
        <p className="plugin-card__tagline">{copy.tagline}</p>
        <PlacesList plugin={plugin} />
        <TrustLine plugin={plugin} />
      </div>
    </article>
  );
}
