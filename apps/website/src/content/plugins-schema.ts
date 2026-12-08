import { Type, type Static } from 'typebox';
import type { Localized } from '../i18n/routes.ts';
import type { CapabilityTier } from './plugins-capabilities.ts';
import {
  PluginCategorySchema,
  type PluginCategory,
  type PluginDemo,
  type PluginUse,
} from './plugins-market-schema.ts';

/**
 * The curated marketplace's build outputs: the `catalog.json` schema the app reads, and the plain
 * data the pages receive through `virtual:atd-plugins*` (`plugins-content.ts`). Everything here
 * except the authored copy is derived from the normalized bundle at build time; client pages
 * import only the types below, so neither `typebox` nor `@atd/plugin-kit` ships to the browser.
 */
export type PluginLayer = 1 | 2 | 3 | 4;

const NonEmpty = Type.String({ minLength: 1 });
const IsoDate = Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' });
const LocalizedTextSchema = Type.Object(
  { en: NonEmpty, zh: NonEmpty },
  { additionalProperties: false },
);

/** User-facing setup flow derived from the bundle, hiding protocol details. */
export const PluginSetupKindSchema = Type.Union([
  Type.Literal('instant'),
  Type.Literal('oauth'),
  Type.Literal('form'),
  Type.Literal('local'),
]);
export type PluginSetupKind = Static<typeof PluginSetupKindSchema>;

/** One external binary prerequisite checked before enabling a local plugin. */
export const CatalogPluginPrerequisiteSchema = Type.Object(
  {
    kind: Type.Literal('binary'),
    command: Type.String({ pattern: '^[A-Za-z0-9._-]+$', maxLength: 64 }),
    label: Type.Optional(LocalizedTextSchema),
    installUrl: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
    installCommand: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
    authHint: Type.Optional(LocalizedTextSchema),
  },
  { additionalProperties: false },
);
export type CatalogPluginPrerequisite = Static<typeof CatalogPluginPrerequisiteSchema>;

/** One plugin in `catalog.json` (version 1). The app reads `id`, `version`, `tarball`, `integrity`. */
export const CatalogPluginEntrySchema = Type.Object(
  {
    id: NonEmpty,
    version: NonEmpty,
    updated: IsoDate,
    tarball: Type.String({ pattern: '^/plugins/packages/[a-z0-9.-]+-[a-f0-9]{16}\\.tgz$' }),
    integrity: Type.String({ pattern: '^sha512-[A-Za-z0-9+/]+=*$' }),
    bytes: Type.Integer({ minimum: 1 }),
    engines: Type.Object({ atd: NonEmpty }, { additionalProperties: false }),
    layer: Type.Union([Type.Literal(1), Type.Literal(2), Type.Literal(3), Type.Literal(4)]),
    category: PluginCategorySchema,
    title: LocalizedTextSchema,
    tagline: LocalizedTextSchema,
    summary: LocalizedTextSchema,
    icon: Type.Union([NonEmpty, Type.Null()]),
    setupKind: PluginSetupKindSchema,
    featured: Type.Boolean(),
    authOptional: Type.Optional(Type.Boolean()),
    prerequisites: Type.Optional(Type.Array(CatalogPluginPrerequisiteSchema)),
  },
  { additionalProperties: false },
);

export const PluginCatalogSchema = Type.Object(
  {
    version: Type.Literal(1),
    generatedAt: IsoDate,
    plugins: Type.Array(CatalogPluginEntrySchema),
  },
  { additionalProperties: false },
);

export type CatalogPluginEntry = Static<typeof CatalogPluginEntrySchema>;
export type PluginCatalog = Static<typeof PluginCatalogSchema>;

export type PluginComponentKind =
  | 'instruction'
  | 'rule'
  | 'command'
  | 'view'
  | 'surface'
  | 'tool'
  | 'hook'
  | 'trigger'
  | 'statusItem'
  | 'automation'
  | 'theme'
  | 'skill'
  | 'agent'
  | 'mcp'
  | 'preset';

/**
 * Where a part of a plugin shows up, in the user's terms, in the order the pages list them. Each
 * maps from the bundle in `plugins-places.ts`; the pages name and explain each one.
 */
export const PLUGIN_PLACES = [
  'menuBar',
  'taskPanel',
  'slashMenu',
  'homeScreen',
  'selectionToolbar',
  'screenshots',
  'window',
  'notifications',
  'agent',
  'background',
  'appearance',
  'commands',
] as const;
export type PluginPlaceId = (typeof PLUGIN_PLACES)[number];

/** When a trigger or an automation runs on its own; `other` for kinds the page only names. */
export type PluginWhen =
  | { kind: 'interval'; minutes: number }
  | { kind: 'daily'; time: string }
  | { kind: 'weekly'; days: number[]; time: string }
  | { kind: 'shortcut'; keys: string }
  | { kind: 'files' }
  | { kind: 'other' };

/** One part of a plugin in one place, labeled by the bundle itself. */
export interface PluginPart {
  kind: PluginComponentKind | 'notifications';
  name: string;
  /** The part's own title (or a rule's reason); null for a hook, which the page describes. */
  label: Localized<string> | null;
  /** The part's own description, when it has one users can read. */
  detail: Localized<string> | null;
  /** A command's placements within this place (`turnActions`), for the page to name. */
  slots?: string[];
  /** A rule's effect. */
  effect?: 'allow' | 'ask' | 'block';
  /** A hook's event and mode. */
  hook?: { event: string; mode: 'policy' | 'observe' };
  /** A trigger's or an automation's timing. */
  when?: PluginWhen;
}

export interface PluginPlace {
  id: PluginPlaceId;
  parts: PluginPart[];
}

/** A setting's default as the page shows it; secrets never have one. */
export type PluginSettingDefault =
  | { kind: 'boolean'; value: boolean }
  | { kind: 'text'; text: Localized<string> };

/** One field of the plugin's settings form, from its settings schema. */
export interface PluginSettingField {
  key: string;
  type: 'boolean' | 'text' | 'number' | 'choice' | 'secret';
  title: Localized<string>;
  description: Localized<string> | null;
  defaultValue: PluginSettingDefault | null;
  /** A choice's options, by their titles. */
  choices: Localized<string>[];
  min?: number;
  max?: number;
  required: boolean;
}

/** Theme tokens the previews draw with, in the order the swatches list them. */
export const THEME_PREVIEW_TOKENS = [
  'background',
  'foreground',
  'card',
  'primary',
  'primary-foreground',
  'secondary',
  'muted',
  'muted-foreground',
  'accent',
  'destructive',
  'border',
  'input',
  'ring',
] as const;
export type ThemePreviewToken = (typeof THEME_PREVIEW_TOKENS)[number];
export type ThemeMode = 'light' | 'dark';

/** A theme the plugin contributes, as its cards and its gallery preview it. */
export interface PluginThemeSummary {
  /** `<slug>/<theme>`: the key of its colors in `virtual:atd-plugin-themes.css`. */
  id: string;
  name: string;
  title: Localized<string>;
}

/**
 * A theme's resolved colors (Atd's own for the tokens it leaves out). Build-time only: the pages
 * paint previews from `virtual:atd-plugin-themes.css`, so the palettes never ship as data.
 */
export interface PluginThemePreview extends PluginThemeSummary {
  palette: Record<ThemeMode, Record<ThemePreviewToken, string>>;
}

/** What the trust summaries say, derived from the bundle's permissions and runtime. */
export interface PluginTrust {
  /** Whether the plugin ships code (a sandboxed runtime). */
  code: boolean;
  /** Permissions the user allows: capability modules beyond those that need none. */
  permissions: number;
  /** Websites it fetches from directly. */
  hosts: string[];
  /** `*`: it may fetch from any website. */
  anyHost: boolean;
  /** Whether it searches or reads the web through Atd. */
  web: boolean;
}

export interface PluginCapabilityReview {
  op: string;
  hosts?: string[];
  purpose: Localized<string>;
  tier: CapabilityTier;
}

export interface PluginHookReview {
  event: string;
  mode: 'policy' | 'observe';
  scopes?: string[];
  volatile: boolean;
}

/** The raw facts of the install review, for Technical details and machine outputs. */
export interface PluginReviewSummary {
  contents: { kind: PluginComponentKind; name: string }[];
  counts: { kind: PluginComponentKind; count: number }[];
  capabilities: PluginCapabilityReview[];
  hooks: PluginHookReview[];
  netHosts: string[];
  anyHost: boolean;
  runtime: { entry: string; resident: boolean } | null;
}

export interface PluginHubCopy {
  title: string;
  tagline: string;
  summary: string;
  updatedLabel: string;
}

/** One curated plugin's summary in `virtual:atd-plugins`, for the hub, search, SEO and llms. */
export interface PluginEntry {
  slug: string;
  version: string;
  order: number;
  updated: string;
  category: PluginCategory;
  /** The single hub hero card (`market.yaml` `featured: true`). */
  featured: boolean;
  /** Featured within its shelf in Explore and the hub's initial highlights. */
  shelfFeatured: boolean;
  setupKind: PluginSetupKind;
  icon: string | null;
  layer: PluginLayer;
  engines: { atd: string };
  /** The first Atd release whose plugin API `engines.atd` accepts, such as `0.13`. */
  minAtd: string;
  tarball: string;
  integrity: string;
  bytes: number;
  places: PluginPlaceId[];
  trust: PluginTrust;
  themes: PluginThemeSummary[];
  copy: Localized<PluginHubCopy>;
}

/** Each plugin's demo by slug, in `virtual:atd-plugin-demos`; null for a theme plugin. */
export type PluginDemos = Record<string, Localized<PluginDemo | null>>;

/** One plugin's detail payload, loaded per plugin from `virtual:atd-plugin/<slug>`. */
export interface PluginDetail {
  slug: string;
  license: string | null;
  repository: string | null;
  keywords: string[];
  review: PluginReviewSummary;
  places: PluginPlace[];
  settings: PluginSettingField[];
  copy: Localized<{ overview: string[]; uses: PluginUse[]; demo: PluginDemo | null }>;
}

/** One search record for MiniSearch, built per language via `virtual:atd-plugins-search/<lang>`. */
export interface PluginSearchRecord {
  id: string;
  slug: string;
  title: string;
  category: PluginCategory;
  summary: string;
  text: string;
}
