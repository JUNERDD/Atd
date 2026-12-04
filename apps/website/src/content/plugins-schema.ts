import { Type, type Static } from 'typebox';
import type { Localized } from '../i18n/routes.ts';

/**
 * Curated plugin marketplace schemas and types. The TypeBox schemas validate `market.yaml` and
 * `catalog.json` at build time in Node (`plugins-content.ts`); client pages import only the
 * TypeScript types below so neither `typebox` nor `@atd/plugin-kit` ships to the browser.
 */
export const PLUGIN_CATEGORIES = ['guardrails', 'workflow', 'interface', 'themes'] as const;
export type PluginCategory = (typeof PLUGIN_CATEGORIES)[number];

export type PluginLayer = 1 | 2 | 3 | 4;

const NonEmpty = Type.String({ minLength: 1 });
const IsoDate = Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' });

export const PluginCategorySchema = Type.Union([
  Type.Literal('guardrails'),
  Type.Literal('workflow'),
  Type.Literal('interface'),
  Type.Literal('themes'),
]);

export const PluginMarketLocaleSchema = Type.Object(
  {
    title: NonEmpty,
    summary: NonEmpty,
    overview: NonEmpty,
    highlights: Type.Array(NonEmpty, { minItems: 1 }),
  },
  { additionalProperties: false },
);

export const PluginMarketSchema = Type.Object(
  {
    category: PluginCategorySchema,
    order: Type.Integer({ minimum: 1 }),
    updated: IsoDate,
    en: PluginMarketLocaleSchema,
    zh: PluginMarketLocaleSchema,
  },
  { additionalProperties: false },
);

export type PluginMarket = Static<typeof PluginMarketSchema>;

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
    title: Type.Object({ en: NonEmpty, zh: NonEmpty }, { additionalProperties: false }),
    summary: Type.Object({ en: NonEmpty, zh: NonEmpty }, { additionalProperties: false }),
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

export interface PluginComponentCount {
  kind: PluginComponentKind;
  count: number;
}

export interface PluginComponentSummary {
  kind: PluginComponentKind;
  name: string;
  label?: Localized<string>;
}

export interface PluginCapabilityReview {
  op: string;
  hosts?: string[];
  purpose: Localized<string>;
}

export interface PluginHookReview {
  event: string;
  mode: 'policy' | 'observe';
  scopes?: string[];
  volatile: boolean;
}

export interface PluginReviewSummary {
  contents: PluginComponentSummary[];
  counts: PluginComponentCount[];
  hasSettings: boolean;
  capabilities: PluginCapabilityReview[];
  hooks: PluginHookReview[];
  netHosts: string[];
  anyHost: boolean;
  runtime: { entry: string; sandboxed: true; resident: boolean } | null;
}

export interface PluginHubCopy {
  title: string;
  summary: string;
  updatedLabel: string;
}

/** One curated plugin's summary, served in `virtual:atd-plugins` for the hub, SEO, and llms. */
export interface PluginEntry {
  slug: string;
  version: string;
  order: number;
  updated: string;
  category: PluginCategory;
  layer: PluginLayer;
  engines: { atd: string };
  tarball: string;
  integrity: string;
  bytes: number;
  componentCounts: PluginComponentCount[];
  hasRuntime: boolean;
  copy: Localized<PluginHubCopy>;
}

/** One plugin's detail payload, served lazily per plugin via `virtual:atd-plugin/<slug>`. */
export interface PluginDetail {
  slug: string;
  license: string | null;
  repository: string | null;
  keywords: string[];
  review: PluginReviewSummary;
  copy: Localized<{
    overview: string[];
    highlights: string[];
  }>;
}

/** One search record for MiniSearch, built per language via `virtual:atd-plugins-search/<lang>`. */
export interface PluginSearchRecord {
  id: string;
  slug: string;
  title: string;
  category: PluginCategory;
  layer: PluginLayer;
  summary: string;
  text: string;
}
