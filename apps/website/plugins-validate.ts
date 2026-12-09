import { existsSync, readFileSync } from 'node:fs';
import { localize, pluginPermissions, reviewHosts, type NormalizedPlugin } from '@atd/plugin-kit';
import { Value } from 'typebox/value';
import { parse } from 'yaml';
import { validateAtdBundleWith } from './plugins-validate-atd.ts';
import { capabilityTier } from './src/content/plugins-capabilities.ts';
import { PluginMarketSchema, type PluginMarket } from './src/content/plugins-market-schema.ts';
import type {
  PluginComponentKind,
  PluginLayer,
  PluginReviewSummary,
} from './src/content/plugins-schema.ts';
import { htmlLang } from './src/i18n/routes.ts';

const ALLOWED_THEME_OPAQUE_TOKENS = new Set([
  'background',
  'foreground',
  'card',
  'popover',
  'primary',
  'primary-foreground',
  'secondary',
  'muted',
  'muted-foreground',
  'accent',
  'destructive',
  'chart-1',
  'chart-2',
  'chart-3',
  'chart-4',
  'chart-5',
]);
const ALLOWED_THEME_ALPHA_TOKENS = new Set(['border', 'input', 'ring']);
const ALLOWED_PANEL_TINTS = new Set([
  'neutral',
  'graphite',
  'blue',
  'purple',
  'green',
  'sand',
  'rose',
  'accent',
]);
const HEX_OPAQUE = /^#[0-9a-fA-F]{6}$/;
const HEX_ALPHA = /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/;

export function failPlugin(slug: string, message: string): never {
  throw new Error(`Plugin "${slug}": ${message}`);
}

/** Validates `best.atd` hooks, instruction budget, prompt commands, automations, agents, and standalone surfaces. */
export function validateAtdBundle(slug: string, plugin: NormalizedPlugin, bundleDir: string): void {
  validateAtdBundleWith(slug, plugin, bundleDir, failPlugin);
}

/** Reads and validates `market.yaml` for one curated plugin. */
export function readPluginMarket(path: string, slug: string): PluginMarket {
  if (!existsSync(path)) failPlugin(slug, 'is missing market.yaml.');
  let data: unknown;
  try {
    data = parse(readFileSync(path, 'utf8'));
  } catch (error) {
    failPlugin(
      slug,
      `has invalid market.yaml (${error instanceof Error ? error.message : String(error)}).`,
    );
  }
  if (!Value.Check(PluginMarketSchema, data)) {
    const issue = [...Value.Errors(PluginMarketSchema, data)][0];
    failPlugin(
      slug,
      issue
        ? `market.yaml ${issue.instancePath || '/'} ${issue.message}.`
        : 'market.yaml is invalid.',
    );
  }
  const day = new Date(`${data.updated}T00:00:00Z`);
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== data.updated) {
    failPlugin(slug, `has invalid updated date "${data.updated}".`);
  }
  return data;
}

/** Splits an overview block scalar into clean paragraphs. */
export function splitOverviewParagraphs(text: string): string[] {
  return text
    .trim()
    .split(/\r?\n\s*\r?\n/)
    .map((paragraph) => paragraph.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

/** Validates a theme component definition against Atd's token allowlist and panel tone bounds. */
export function validateThemeDefinition(
  slug: string,
  themeName: string,
  definition: unknown,
): void {
  if (typeof definition !== 'object' || definition === null || Array.isArray(definition)) {
    failPlugin(slug, `theme "${themeName}" must be a JSON object.`);
  }
  const record = definition as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== 'light' && key !== 'dark' && key !== 'panelBackground') {
      failPlugin(slug, `theme "${themeName}" has disallowed top-level key "${key}".`);
    }
  }
  for (const mode of ['light', 'dark'] as const) {
    const tokens = record[mode];
    if (tokens === undefined) continue;
    if (typeof tokens !== 'object' || tokens === null || Array.isArray(tokens)) {
      failPlugin(slug, `theme "${themeName}.${mode}" must be an object.`);
    }
    for (const [token, value] of Object.entries(tokens as Record<string, unknown>)) {
      if (ALLOWED_THEME_OPAQUE_TOKENS.has(token)) {
        if (typeof value !== 'string' || !HEX_OPAQUE.test(value)) {
          failPlugin(slug, `theme "${themeName}.${mode}.${token}" must be #rrggbb.`);
        }
      } else if (ALLOWED_THEME_ALPHA_TOKENS.has(token)) {
        if (typeof value !== 'string' || !HEX_ALPHA.test(value)) {
          failPlugin(slug, `theme "${themeName}.${mode}.${token}" must be #rrggbb or #rrggbbaa.`);
        }
      } else {
        failPlugin(slug, `theme "${themeName}.${mode}" uses disallowed token "${token}".`);
      }
    }
  }
  const panel = record.panelBackground;
  if (panel !== undefined) {
    if (typeof panel !== 'object' || panel === null || Array.isArray(panel)) {
      failPlugin(slug, `theme "${themeName}.panelBackground" must be an object.`);
    }
    const { tint, tone, ...rest } = panel as Record<string, unknown>;
    if (Object.keys(rest).length > 0) {
      failPlugin(slug, `theme "${themeName}.panelBackground" has unknown keys.`);
    }
    if (tint !== undefined && (typeof tint !== 'string' || !ALLOWED_PANEL_TINTS.has(tint))) {
      failPlugin(slug, `theme "${themeName}.panelBackground.tint" is invalid.`);
    }
    if (tone !== undefined) {
      if (typeof tone !== 'object' || tone === null || Array.isArray(tone)) {
        failPlugin(slug, `theme "${themeName}.panelBackground.tone" must be an object.`);
      }
      const { dark, light, ...toneRest } = tone as Record<string, unknown>;
      if (Object.keys(toneRest).length > 0) {
        failPlugin(slug, `theme "${themeName}" tone has unknown keys.`);
      }
      if (
        dark !== undefined &&
        (!Number.isInteger(dark) || Number(dark) < 0 || Number(dark) > 64)
      ) {
        failPlugin(slug, `theme "${themeName}" dark tone must be an integer 0..64.`);
      }
      if (
        light !== undefined &&
        (!Number.isInteger(light) || Number(light) < 224 || Number(light) > 255)
      ) {
        failPlugin(slug, `theme "${themeName}" light tone must be an integer 224..255.`);
      }
    }
  }
}

/**
 * Derives the plugin's architectural layer (1..4) from its normalized bundle:
 * L4 agent hooks (or headless runtime), L3 custom HTML surfaces, L2 host views/status items,
 * and L1 pure declarative content.
 */
export function layerOf(plugin: NormalizedPlugin): PluginLayer {
  const kinds = new Set(plugin.components.map((component) => component.kind));
  if (kinds.has('hook')) return 4;
  if (kinds.has('surface')) return 3;
  if (kinds.has('view') || kinds.has('statusItem')) return 2;
  if (plugin.atd?.runtime !== undefined) return 4;
  return 1;
}

/** The raw facts of the install review, read straight from the normalized bundle. */
export function buildReviewSummary(plugin: NormalizedPlugin): PluginReviewSummary {
  const slug = plugin.manifest.name;
  const locales = plugin.atd?.locales;
  const permissions = pluginPermissions(plugin);
  const { netHosts, anyHost } = reviewHosts(permissions);
  const counts = new Map<PluginComponentKind, number>();
  const contents = plugin.components.map((component) => {
    const kind: PluginComponentKind = component.kind;
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
    return { kind, name: component.name };
  });
  return {
    contents,
    counts: [...counts].map(([kind, count]) => ({ kind, count })),
    capabilities: permissions.capabilities.map((cap) => {
      const tier = capabilityTier(cap.op);
      if (tier === null) {
        failPlugin(slug, `asks for "${cap.op}", which src/content/plugins-capabilities.ts lacks.`);
      }
      return {
        op: cap.op,
        ...(cap.hosts ? { hosts: [...cap.hosts] } : {}),
        purpose: {
          en: localize(locales, cap.purpose, htmlLang.en),
          zh: localize(locales, cap.purpose, htmlLang.zh),
        },
        tier,
      };
    }),
    hooks: permissions.hooks.map((hook) => ({
      event: hook.event,
      mode: hook.mode,
      ...(hook.scopes ? { scopes: [...hook.scopes] } : {}),
      volatile: hook.volatile,
    })),
    netHosts,
    anyHost,
    runtime: plugin.atd?.runtime
      ? { entry: plugin.atd.runtime.entry, resident: plugin.atd.runtime.resident }
      : null,
  };
}
