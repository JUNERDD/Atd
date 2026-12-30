/**
 * The curated plugins in the plain-text references for language models: one index line per plugin
 * in `llms.txt`, and in `llms-full.txt` each plugin in English as its page tells it: what it does,
 * what you can do with it, where it shows up in Atd, its settings, and what it runs, reaches and
 * asks for.
 */
import { listingPage, PLUGIN_SHELVES } from '../src/content/plugin-listing.ts';
import { capabilityModule } from '../src/content/plugins-capabilities.ts';
import type { PluginDetail, PluginEntry, PluginPart } from '../src/content/plugins-schema.ts';
import { pluginsCopy } from '../src/pages/plugins/copy.ts';
import { detailCopy, whenText } from '../src/pages/plugins/detail-copy.ts';
import { privacyCopy } from '../src/pages/plugins/privacy-copy.ts';
import { editionLines, indexLine } from './llms-text.ts';

const hub = pluginsCopy.en;
const page = detailCopy.en;
const privacy = privacyCopy.en;

/** The `llms.txt` lines: the hub, populated categories, JSON catalog and each plugin. */
export function pluginsIndexLines(origin: string, plugins: readonly PluginEntry[]): string[] {
  return [
    indexLine(origin, 'plugins', hub.title, hub.headDescription),
    ...PLUGIN_SHELVES.flatMap((shelf) => {
      if (shelf === 'all' || !plugins.some((plugin) => plugin.category === shelf)) return [];
      const name = hub.categoryNames[shelf];
      return [
        indexLine(origin, listingPage(shelf), `${name} plugins`, `Browse the ${name} category`),
      ];
    }),
    `- [Plugin Catalog JSON](${origin}/plugins/catalog.json): version 1 machine-readable catalog with SHA-512 SRI integrity hashes and tarball paths`,
    ...plugins.map((plugin) =>
      indexLine(origin, `plugins/${plugin.slug}`, plugin.copy.en.title, plugin.copy.en.summary),
    ),
  ];
}

function partText(part: PluginPart): string {
  const label = part.hook
    ? (privacy.hookEvents[part.hook.event] ?? privacy.hookModes[part.hook.mode])
    : (part.label?.en ?? part.name);
  const when = part.when
    ? ` (${whenText(part.when, page)}${part.when.kind === 'shortcut' ? ` ${part.when.keys}` : ''})`
    : '';
  return `${label}${when}`;
}

function placeLines(detail: PluginDetail): string[] {
  return detail.places.flatMap((place) => {
    const name = hub.places[place.id];
    const parts = place.parts.filter((part) => part.effect === undefined).map(partText);
    const rules = (['block', 'ask', 'allow'] as const).flatMap((effect) => {
      const labels = place.parts
        .filter((part) => part.effect === effect)
        .map((part) => part.label?.en ?? part.name);
      return labels.length === 0 ? [] : [`  - ${page.rules[effect]}: ${labels.join(' ')}`];
    });
    return [
      `- ${name}: ${parts.length > 0 ? parts.join('; ') : page.placeDescriptions[place.id]}`,
      ...rules,
    ];
  });
}

function settingLines(detail: PluginDetail): string[] {
  return detail.settings.map((field) => {
    const start =
      field.type === 'secret'
        ? page.settings.secret
        : field.defaultValue?.kind === 'boolean'
          ? field.defaultValue.value
            ? page.settings.on
            : page.settings.off
          : field.defaultValue
            ? field.defaultValue.text.en
            : page.settings.empty;
    const description = field.description ? ` ${field.description.en}` : '';
    return `- ${field.title.en}:${description} (${page.settings.defaultValue.toLowerCase()} ${start})`;
  });
}

function privacyLines(detail: PluginDetail): string[] {
  const { review } = detail;
  const hosts = review.netHosts.filter((host) => host !== '*');
  const internet = review.anyHost
    ? privacy.internet.anyHost
    : hosts.length > 0
      ? privacy.internet.hosts(hosts.join(', '))
      : privacy.internet.offline;
  const asks =
    review.capabilities.length === 0
      ? [`- ${privacy.permissionsTitle}: ${privacy.noPermissions}`]
      : review.capabilities.map(
          (cap) =>
            `- ${privacy.modules[capabilityModule(cap.op)] ?? cap.op} (${privacy.tiers[cap.tier].name}): ${cap.purpose.en}`,
        );
  const code = !review.runtime
    ? privacy.code.none
    : review.runtime.resident
      ? `${privacy.code.sandboxed} ${privacy.code.resident}`
      : privacy.code.sandboxed;
  return [
    `- ${privacy.codeTitle}: ${code}`,
    `- ${privacy.internetTitle}: ${internet}`,
    ...asks,
    ...review.hooks.map(
      (hook) =>
        `- ${privacy.hooksTitle}: ${privacy.hookEvents[hook.event] ?? hook.event} (${privacy.hookModes[hook.mode]})`,
    ),
  ];
}

/** The `llms-full.txt` reference section for all curated plugins in English. */
export function pluginsReferenceLines(
  origin: string,
  plugins: readonly PluginEntry[],
  details: ReadonlyMap<string, PluginDetail>,
): string[] {
  return plugins.flatMap((plugin) => {
    const detail = details.get(plugin.slug);
    if (!detail) throw new Error(`llms-full.txt needs the detail of plugins/${plugin.slug}.`);
    const copy = detail.copy.en;
    const settings = settingLines(detail);
    return [
      `### ${plugin.copy.en.title} (\`${plugin.slug}\`)`,
      '',
      ...editionLines(origin, `plugins/${plugin.slug}`),
      `Install link: atd://plugins/${plugin.slug}`,
      `Package: ${origin}${plugin.tarball} (${plugin.integrity})`,
      `Version ${plugin.version} · ${hub.categoryNames[plugin.category]} · ${page.requires(plugin.minAtd)}`,
      '',
      plugin.copy.en.tagline,
      '',
      ...copy.overview.flatMap((paragraph) => [paragraph, '']),
      `#### ${page.usesHeading}`,
      '',
      ...copy.uses.map((use) => `- ${use.title}: ${use.text}`),
      '',
      `#### ${page.placesHeading}`,
      '',
      ...placeLines(detail),
      '',
      ...(settings.length > 0 ? [`#### ${page.settingsHeading}`, '', ...settings, ''] : []),
      `#### ${privacy.heading}`,
      '',
      ...privacyLines(detail),
      '',
    ];
  });
}
