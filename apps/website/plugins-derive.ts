import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { localize, type NormalizedPlugin } from '@atd/plugin-kit';
import { capabilityModule } from './src/content/plugins-capabilities.ts';
import type { PluginAuthMode } from './src/content/plugins-market-schema.ts';
import type {
  CatalogPluginPrerequisite,
  PluginReviewSummary,
  PluginSettingDefault,
  PluginSettingField,
  PluginSetupKind,
  PluginTrust,
} from './src/content/plugins-schema.ts';
import { htmlLang, type Localized } from './src/i18n/routes.ts';
import { failPlugin } from './plugins-validate.ts';

/**
 * Facts the plugin pages show that the bundle states for itself: its settings form, what the
 * trust summaries say, its setup flow, prerequisites, brand icon, and the first Atd release it
 * runs on. Places live in `plugins-places.ts` and theme previews in `plugins-themes.ts`.
 */

/**
 * The first Atd release of each plugin API `major.minor` (`plugin-manifest.md`: Atd 0.13.0 has
 * plugin API 1.0.0). Add a row when Atd raises its plugin API; an unknown one fails the build.
 */
const ATD_RELEASE_OF_API: Readonly<Record<string, string>> = {
  '1.0': '0.13',
  '1.1': '0.13.1',
};

/** The first Atd release whose plugin API satisfies `engines.atd` (`^1.0.0` → `0.13`). */
export function minAtdRelease(slug: string, range: string): string {
  const match = /^(?:\^|~|>=)?\s*(\d+)\.(\d+)(?:\.\d+)?$/.exec(range.trim());
  const release = match ? ATD_RELEASE_OF_API[`${match[1]}.${match[2]}`] : undefined;
  if (!release) {
    failPlugin(slug, `engines.atd "${range}" names no Atd release plugins-derive.ts knows.`);
  }
  return release;
}

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** The settings form Atd draws from the bundle's settings schema, field by field. */
export function deriveSettings(plugin: NormalizedPlugin): PluginSettingField[] {
  const schema = plugin.atd?.settings?.schema;
  const properties = record(schema?.properties);
  if (!properties) return [];
  const locales = plugin.atd?.locales;
  const text = (value: unknown): Localized<string> | null =>
    typeof value === 'string' && value.trim() !== ''
      ? { en: localize(locales, value, htmlLang.en), zh: localize(locales, value, htmlLang.zh) }
      : null;
  const literal = (value: string): Localized<string> => ({ en: value, zh: value });
  const required = new Set(
    Array.isArray(schema?.required)
      ? schema.required.filter((key): key is string => typeof key === 'string')
      : [],
  );

  return Object.entries(properties).flatMap(([key, raw]) => {
    const property = record(raw);
    if (!property) return [];
    const options = Array.isArray(property.oneOf)
      ? property.oneOf.flatMap((option) => {
          const entry = record(option);
          return entry && 'const' in entry
            ? [{ value: entry.const, title: text(entry.title) }]
            : [];
        })
      : Array.isArray(property.enum)
        ? property.enum.map((value) => ({ value, title: null }))
        : [];
    const choiceTitle = (value: unknown) =>
      options.find((option) => option.value === value)?.title ?? literal(String(value));
    const type: PluginSettingField['type'] =
      options.length > 0
        ? 'choice'
        : property.type === 'boolean'
          ? 'boolean'
          : property.type === 'number' || property.type === 'integer'
            ? 'number'
            : property.type === 'string' && property.writeOnly === true
              ? 'secret'
              : 'text';
    const fallback = property.default;
    let defaultValue: PluginSettingDefault | null = null;
    if (type === 'boolean' && typeof fallback === 'boolean') {
      defaultValue = { kind: 'boolean', value: fallback };
    } else if (type === 'choice' && fallback !== undefined) {
      defaultValue = { kind: 'text', text: choiceTitle(fallback) };
    } else if (
      (type === 'number' || type === 'text') &&
      (typeof fallback === 'number' || (typeof fallback === 'string' && fallback !== ''))
    ) {
      defaultValue = { kind: 'text', text: literal(String(fallback)) };
    }
    return [
      {
        key,
        type,
        title: text(property.title) ?? literal(key),
        description: text(property.description),
        defaultValue,
        choices: options.map((option) => option.title ?? literal(String(option.value))),
        ...(typeof property.minimum === 'number' ? { min: property.minimum } : {}),
        ...(typeof property.maximum === 'number' ? { max: property.maximum } : {}),
        required: required.has(key),
      },
    ];
  });
}

/** What the trust summaries say, from the review's raw facts. */
export function deriveTrust(review: PluginReviewSummary): PluginTrust {
  const granted = new Set(
    review.capabilities
      .filter((cap) => cap.tier === 'grant' || cap.tier === 'sensitive')
      .map((cap) => capabilityModule(cap.op)),
  );
  return {
    code: review.runtime !== null,
    permissions: granted.size,
    hosts: review.netHosts.filter((host) => host !== '*'),
    anyHost: review.anyHost,
    web: review.capabilities.some((cap) => capabilityModule(cap.op) === 'web'),
  };
}

function requiredSettingKeys(plugin: NormalizedPlugin): string[] {
  const schema = plugin.atd?.settings?.schema;
  if (!Array.isArray(schema?.required)) return [];
  return schema.required.filter((key): key is string => typeof key === 'string' && key !== '');
}

function isLoopbackHttpUrl(raw: string): boolean {
  try {
    const host = new URL(raw).hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

/** Derives the user-facing setup flow from the normalized bundle and optional `authMode`. */
export function deriveSetupKind(
  normalized: NormalizedPlugin,
  authMode?: PluginAuthMode,
): PluginSetupKind {
  const mcps = normalized.components.filter((component) => component.kind === 'mcp');
  const required = requiredSettingKeys(normalized);
  const hasPrerequisites = (normalized.atd?.prerequisites?.length ?? 0) > 0;

  if (required.length > 0) return 'form';
  if (
    mcps.some(
      (component) =>
        component.transport.type === 'stdio' || isLoopbackHttpUrl(component.transport.url),
    ) ||
    hasPrerequisites
  ) {
    return 'local';
  }
  if (mcps.length > 0 && authMode === 'none') return 'instant';
  if (mcps.length > 0) return 'oauth';
  return 'instant';
}

function localizedPrerequisiteText(
  locales: NonNullable<NormalizedPlugin['atd']>['locales'] | undefined,
  value: unknown,
): Localized<string> | undefined {
  if (typeof value === 'string' && value.trim() !== '') {
    const en = localize(locales, value, htmlLang.en).trim();
    const zh = localize(locales, value, htmlLang.zh).trim();
    return en !== '' && zh !== '' ? { en, zh } : undefined;
  }
  const entry = record(value);
  if (
    entry &&
    typeof entry.en === 'string' &&
    entry.en.trim() !== '' &&
    typeof entry.zh === 'string' &&
    entry.zh.trim() !== ''
  ) {
    return { en: entry.en.trim(), zh: entry.zh.trim() };
  }
  return undefined;
}

/** Extracts localized external binary prerequisites declared under `extensions["best.atd"]`. */
export function derivePrerequisites(
  normalized: NormalizedPlugin,
): CatalogPluginPrerequisite[] | undefined {
  const rawList = normalized.atd?.prerequisites;
  if (!rawList || rawList.length === 0) return undefined;
  const locales = normalized.atd?.locales;
  const items: CatalogPluginPrerequisite[] = [];
  for (const entry of rawList) {
    const command = entry.command.trim();
    if (command === '') continue;
    const label = localizedPrerequisiteText(locales, entry.label);
    const authHint = localizedPrerequisiteText(locales, entry.authHint);
    const installUrl = entry.installUrl?.trim();
    const installCommand = entry.installCommand?.trim();
    items.push({
      kind: 'binary',
      command,
      ...(label ? { label } : {}),
      ...(installUrl ? { installUrl } : {}),
      ...(installCommand ? { installCommand } : {}),
      ...(authHint ? { authHint } : {}),
    });
  }
  return items.length > 0 ? items : undefined;
}

const iconManifestCache = new Map<string, Readonly<Record<string, string>>>();

/** Path to the shared marketplace brand icon index in `packages/ui`. */
export function marketplaceIconsPath(root: string): string {
  return resolve(root, '../../packages/ui/src/assets/brands/marketplace.json');
}

/** Clears the cached marketplace brand icon manifest between builds/reloads. */
export function clearMarketplaceIconCache(): void {
  iconManifestCache.clear();
}

function readMarketplaceIcons(root: string): Readonly<Record<string, string>> {
  const manifestPath = marketplaceIconsPath(root);
  const cached = iconManifestCache.get(manifestPath);
  if (cached) return cached;
  if (!existsSync(manifestPath)) {
    const empty: Readonly<Record<string, string>> = {};
    iconManifestCache.set(manifestPath, empty);
    return empty;
  }
  const parsed = record(JSON.parse(readFileSync(manifestPath, 'utf8')));
  const source = record(parsed?.icons) ?? record(parsed?.plugins) ?? parsed ?? {};
  const map: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    const entry = record(value);
    if (entry && typeof entry.file === 'string' && entry.file.trim() !== '') {
      map[key] = entry.file.trim();
    } else if (
      typeof value === 'string' &&
      value.trim() !== '' &&
      key !== 'description' &&
      key !== 'note'
    ) {
      map[key] = value.trim();
    }
  }
  iconManifestCache.set(manifestPath, map);
  return map;
}

/** Resolves a plugin's verified brand SVG path from `packages/ui/src/assets/brands/marketplace.json`. */
export function resolveMarketplaceIcon(
  root: string,
  slug: string,
  explicitIcon?: string,
): string | null {
  const key = explicitIcon ?? slug;
  const icons = readMarketplaceIcons(root);
  return Object.hasOwn(icons, key) ? (icons[key] ?? null) : null;
}
