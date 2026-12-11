import { ArrowRight } from 'lucide-react';
import { Link } from 'react-router';
import { demos } from 'virtual:atd-plugin-demos';
import type { PluginEntry } from '../../content/plugins-schema';
import { useCopy, useLang } from '../../i18n/lang';
import { pagePath } from '../../i18n/routes';
import { pluginsCopy } from './copy';
import { PluginInstallBar } from './install-bar';
import { PlacesList, PluginBrandPreview, TrustLine } from './plugin-card';
import { DemoScene } from './scene/demo-scene';
import { ThemeSwatches } from './themes/theme-preview';

/**
 * The hub's featured plugin: a large card with its live demo beside its title, tagline, the places
 * it shows up in, its trust summary, Install in Atd and a link to its details. Like every plugin
 * card, the whole card opens the plugin's page through its title link, whose target covers the
 * card, demo included; the install bar and the details button keep their own clicks above it.
 */
export function FeaturedPlugin({ plugin }: { plugin: PluginEntry }) {
  const t = useCopy(pluginsCopy);
  const lang = useLang();
  const copy = plugin.copy[lang];
  const href = pagePath(lang, `plugins/${plugin.slug}`);
  const demo = Object.hasOwn(demos, plugin.slug) ? demos[plugin.slug]?.[lang] : null;
  return (
    <article className="card plugin-featured" aria-labelledby="plugin-featured-title">
      <div className="plugin-featured__copy" data-reveal-group="">
        <p className="plugin-featured__eyebrow legend" data-reveal="fade">
          <span className="led" aria-hidden="true" />
          {t.featured} · {t.categoryNames[plugin.category]}
        </p>
        <h2 id="plugin-featured-title" className="plugin-featured__title" data-reveal="rise">
          <Link className="card__link" to={href}>
            {copy.title}
          </Link>
        </h2>
        <p className="plugin-featured__tagline" data-reveal="fade">
          {copy.tagline}
        </p>
        <div className="plugin-featured__facts" data-reveal="fade">
          <PlacesList plugin={plugin} />
          <TrustLine plugin={plugin} />
        </div>
        <div className="plugin-featured__actions" data-reveal="fade">
          <PluginInstallBar
            plugin={plugin}
            secondary={
              <Link className="btn-bordered btn-large plugin-featured__details" to={href}>
                {t.details}
                <ArrowRight aria-hidden="true" />
              </Link>
            }
          />
        </div>
      </div>
      <div className="plugin-featured__demo">
        {demo ? (
          <DemoScene demo={demo} variant="full" plugin={copy.title} />
        ) : plugin.themes.length > 0 ? (
          <div className="display">
            <ThemeSwatches themes={plugin.themes} plugin={copy.title} />
          </div>
        ) : (
          <PluginBrandPreview icon={plugin.icon} title={copy.title} />
        )}
      </div>
    </article>
  );
}
