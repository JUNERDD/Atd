import { ShieldCheck } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { demos } from 'virtual:atd-plugin-demos';
import { loadPluginDemos } from 'virtual:atd-plugins';
import type { PluginDemo } from '../../content/plugins-market-schema';
import type { PluginEntry } from '../../content/plugins-schema';
import { useCopy, useLang } from '../../i18n/lang';
import { pagePath, type Lang } from '../../i18n/routes';
import { useInView } from '../../lib/use-in-view';
import { pluginsCopy } from './copy';
import { DemoScene } from './scene/demo-scene';
import { ThemeSwatches } from './themes/theme-preview';
import { trustLine } from './trust';

type LangDemoMap = Readonly<Record<string, PluginDemo | null>>;
const loadedDemos: Partial<Record<Lang, LangDemoMap>> = {};
const pendingDemos: Partial<Record<Lang, Promise<LangDemoMap>>> = {};

function fetchLangDemos(lang: Lang): Promise<LangDemoMap> {
  if (loadedDemos[lang]) return Promise.resolve(loadedDemos[lang]);
  pendingDemos[lang] ??= loadPluginDemos(lang)
    .then((map) => {
      loadedDemos[lang] = map;
      return map;
    })
    .catch((error) => {
      delete pendingDemos[lang];
      throw error;
    });
  return pendingDemos[lang];
}

function LazyDemoPreview({ slug, lang, title }: { slug: string; lang: Lang; title: string }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const inView = useInView(hostRef, { rootMargin: '300px 0px', once: true });
  const [demosByLang, setDemosByLang] = useState<Partial<Record<Lang, LangDemoMap>>>(() => ({
    ...loadedDemos,
  }));
  const map = demosByLang[lang] ?? loadedDemos[lang];

  useEffect(() => {
    if (!inView || map) return;
    let active = true;
    void fetchLangDemos(lang)
      .then((next) => {
        if (!active) return;
        setDemosByLang((current) => ({ ...current, [lang]: next }));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [inView, lang, map]);

  const demo = map && Object.hasOwn(map, slug) ? map[slug] : null;
  if (demo) return <DemoScene demo={demo} variant="compact" plugin={title} />;
  return <div ref={hostRef} aria-hidden="true" />;
}

/** A card's picture of the plugin: its demo set small, or its themes' swatches. */
export function CardPreview({ plugin }: { plugin: PluginEntry }) {
  const lang = useLang();
  const title = plugin.copy[lang].title;
  if (Object.hasOwn(demos, plugin.slug)) {
    const demo = demos[plugin.slug]?.[lang];
    if (demo) return <DemoScene demo={demo} variant="compact" plugin={title} />;
  }
  if (plugin.themes.length > 0) return <ThemeSwatches themes={plugin.themes} plugin={title} />;
  if (Object.hasOwn(demos, plugin.slug)) return null;
  return <LazyDemoPreview slug={plugin.slug} lang={lang} title={title} />;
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
