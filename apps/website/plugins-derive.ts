import { localize, type NormalizedPlugin } from '@atd/plugin-kit';
import { capabilityModule } from './src/content/plugins-capabilities.ts';
import type {
  PluginReviewSummary,
  PluginSettingDefault,
  PluginSettingField,
  PluginTrust,
} from './src/content/plugins-schema.ts';
import { htmlLang, type Localized } from './src/i18n/routes.ts';
import { failPlugin } from './plugins-validate.ts';

/**
 * Facts the plugin pages show that the bundle states for itself: its settings form, what the
 * trust summaries say, and the first Atd release it runs on. Places live in `plugins-places.ts`
 * and theme previews in `plugins-themes.ts`.
 */

/**
 * The first Atd release of each plugin API `major.minor` (`plugin-manifest.md`: Atd 0.13.0 has
 * plugin API 1.0.0). Add a row when Atd raises its plugin API; an unknown one fails the build.
 */
const ATD_RELEASE_OF_API: Readonly<Record<string, string>> = { '1.0': '0.13' };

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
