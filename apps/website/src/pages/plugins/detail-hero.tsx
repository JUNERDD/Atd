import {
  AppWindowMac,
  CalendarClock,
  FileText,
  Globe,
  KeyRound,
  Scale,
  Terminal,
  WifiOff,
  type LucideIcon,
} from 'lucide-react';
import type { PluginDetail, PluginEntry } from '../../content/plugins-schema';
import { useCopy, useLang } from '../../i18n/lang';
import { pluginsCopy } from './copy';
import { detailCopy } from './detail-copy';
import { PluginInstallBar } from './install-bar';
import { DemoScene } from './scene/demo-scene';
import { ThemeGallery } from './themes/theme-preview';
import { reachOf } from './trust';

interface Fact {
  key: string;
  Icon: LucideIcon;
  label: string;
  value: string;
}

/**
 * The hero's facts at a glance, as an app store lists them under its Get button: a label over each
 * value (what it runs, what it asks for, where it connects, its license, the Atd it needs and when
 * it changed), three to a row where they fit.
 */
function Glance({ entry, detail }: { entry: PluginEntry; detail: PluginDetail }) {
  const d = useCopy(detailCopy);
  const t = useCopy(pluginsCopy).trust;
  const g = d.glance;
  const lang = useLang();
  const { trust } = entry;
  const reach = reachOf(trust);
  const network =
    reach.kind === 'sites'
      ? t.join(reach.sites)
      : reach.kind === 'manySites'
        ? g.manySites(reach.count)
        : g[reach.kind];
  const facts: Fact[] = [
    {
      key: 'code',
      Icon: trust.code ? Terminal : FileText,
      label: g.code,
      value: trust.code ? g.sandboxed : g.none,
    },
    {
      key: 'permissions',
      Icon: KeyRound,
      label: g.permissions,
      value: trust.permissions > 0 ? String(trust.permissions) : g.none,
    },
    {
      key: 'network',
      Icon: reach.kind === 'offline' ? WifiOff : Globe,
      label: g.network,
      value: network,
    },
    ...(detail.license
      ? [{ key: 'license', Icon: Scale, label: d.license, value: detail.license }]
      : []),
    { key: 'requires', Icon: AppWindowMac, label: g.requires, value: g.atd(entry.minAtd) },
    {
      key: 'updated',
      Icon: CalendarClock,
      label: g.updated,
      value: entry.copy[lang].updatedLabel,
    },
  ];
  return (
    <div className="plugin-glance">
      <h2 className="sr-only">{g.label}</h2>
      <dl className="plugin-glance__list">
        {facts.map(({ key, Icon, label, value }) => (
          <div key={key} className="plugin-glance__fact">
            <dt className="plugin-glance__label">
              <Icon aria-hidden="true" />
              {label}
            </dt>
            <dd className="plugin-glance__value">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/**
 * A plugin's hero: shelf, title, tagline and summary, Install in Atd with its fallback, and its
 * facts at a glance. Beside it on wide
 * screens, below it on narrow ones: the plugin's demo, or its themes in light and dark.
 */
export function PluginHero({ entry, detail }: { entry: PluginEntry; detail: PluginDetail }) {
  const t = useCopy(pluginsCopy);
  const d = useCopy(detailCopy);
  const lang = useLang();
  const copy = entry.copy[lang];
  const demo = detail.copy[lang].demo;

  return (
    <header className="plugin-hero">
      <div className="plugin-hero__copy" data-reveal-group="">
        <p className="legend plugin-hero__shelf" data-reveal="fade">
          {t.categoryNames[entry.category]}
        </p>
        <h1 id="plugin-detail-title" className="plugin-hero__title" data-reveal="rise">
          {copy.title}
        </h1>
        <p className="plugin-hero__tagline" data-reveal="fade">
          {copy.tagline}
        </p>
        <p className="plugin-hero__summary" data-reveal="fade">
          {copy.summary}
        </p>
        <div className="plugin-hero__install" data-reveal="fade">
          <PluginInstallBar plugin={entry} />
        </div>
        <div className="plugin-hero__facts" data-reveal="fade">
          <Glance entry={entry} detail={detail} />
        </div>
      </div>
      <div className="plugin-hero__stage">
        {demo ? (
          <DemoScene demo={demo} variant="full" plugin={copy.title} />
        ) : entry.themes.length > 0 ? (
          <ThemeGallery themes={entry.themes} plugin={copy.title} label={d.themesLabel} />
        ) : null}
      </div>
    </header>
  );
}
