import type { PluginTrust } from '../../content/plugins-schema';
import type { Lang } from '../../i18n/routes';
import { pluginsCopy } from './copy';

/** More sites than this read as a count (`connects to 3 websites`). */
const MAX_NAMED_SITES = 2;

/** A host's site: its last two labels (`api.open-meteo.com` → `open-meteo.com`). */
const siteOf = (host: string) => host.split('.').slice(-2).join('.');

/**
 * The sites a plugin reaches, as few names as stay true: a lone host by its full name, several
 * hosts of one site by that site.
 */
function namedSites(hosts: readonly string[]): string[] {
  const sites = [...new Set(hosts.map(siteOf))];
  return hosts.length === 1 ? [...hosts] : sites;
}

/** Where a plugin goes online: anywhere, named sites, more sites than are named, only through
 * Atd's web search, or nowhere. */
export type Reach =
  | { kind: 'anyHost' }
  | { kind: 'sites'; sites: string[] }
  | { kind: 'manySites'; count: number }
  | { kind: 'web' }
  | { kind: 'offline' };

export function reachOf(trust: PluginTrust): Reach {
  if (trust.anyHost) return { kind: 'anyHost' };
  const sites = namedSites(trust.hosts);
  if (sites.length > MAX_NAMED_SITES) return { kind: 'manySites', count: sites.length };
  if (sites.length > 0) return { kind: 'sites', sites };
  if (trust.web) return { kind: 'web' };
  return { kind: 'offline' };
}

/** Where the plugin goes online, or that it never does, in lower case after another part. */
export function networkPhrase(trust: PluginTrust, lang: Lang): string {
  const t = pluginsCopy[lang].trust;
  const reach = reachOf(trust);
  switch (reach.kind) {
    case 'anyHost':
      return t.anyHost;
    case 'manySites':
      return t.manyHosts(reach.count);
    case 'sites':
      return t.hosts(t.join(reach.sites));
    case 'web':
      return t.web;
    case 'offline':
      return t.offline;
  }
}

/** Whether the plugin is only declarative content that asks for nothing and never goes online. */
export function isQuiet(trust: PluginTrust): boolean {
  return (
    !trust.code &&
    trust.permissions === 0 &&
    !trust.anyHost &&
    trust.hosts.length === 0 &&
    !trust.web
  );
}

/**
 * A card's one-line trust summary: `No code · No permissions`, or what it asks for and where it
 * connects (`Asks for 3 permissions · connects to api.github.com`).
 */
export function trustLine(trust: PluginTrust, lang: Lang): string {
  const t = pluginsCopy[lang].trust;
  if (isQuiet(trust)) return `${t.noCode} · ${t.permissions(0)}`;
  return `${t.permissions(trust.permissions)} · ${networkPhrase(trust, lang)}`;
}
