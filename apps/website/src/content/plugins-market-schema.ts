import { Type, type Static, type TSchema } from 'typebox';

/**
 * The authored half of a curated plugin: `apps/website/plugins/<slug>/market.yaml`. It holds only
 * what the bundle cannot say for itself, in the words of someone choosing a plugin: the value in
 * one line, what it lets you do, and a scene of it at work in Atd. Facts the bundle already states
 * (parts, places, settings, permissions, hosts) are derived at build time, never restated here.
 * Validated in Node by `readPluginMarket` (`plugins-validate.ts`); the client imports types only.
 */

/** Marketplace shelves, named for what the user wants rather than how the plugin is built. */
export const PluginCategorySchema = Type.Union([
  Type.Literal('business'),
  Type.Literal('developer'),
  Type.Literal('data'),
  Type.Literal('productivity'),
  Type.Literal('design'),
  Type.Literal('science'),
  Type.Literal('safety'),
  Type.Literal('appearance'),
]);
export type PluginCategory = Static<typeof PluginCategorySchema>;

/** Optional override for remote HTTP MCP authentication behavior in `catalog.json`. */
export const PluginAuthModeSchema = Type.Union([
  Type.Literal('none'),
  Type.Literal('optional-oauth'),
]);
export type PluginAuthMode = Static<typeof PluginAuthModeSchema>;

const closed = { additionalProperties: false } as const;
const Text = (maxLength: number) => Type.String({ minLength: 1, maxLength });
const IsoDate = Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' });
/** One demo step: an object with exactly one key naming what it shows. */
const step = <K extends string, S extends TSchema>(key: K, value: S) =>
  Type.Object({ [key]: value } as { [P in K]: S }, closed);

/** A message the user sends in the task panel. */
const DemoUserSchema = step('user', Text(200));
/** The agent's reply text. */
const DemoAgentSchema = step('agent', Text(240));
/** A tool call the agent makes, with what it printed and the plugin's note on it. */
const DemoToolSchema = step(
  'tool',
  Type.Object(
    {
      /** The tool as Atd labels it, such as `bash`, `read` or `edit`. */
      name: Text(40),
      /** The command or path the call acts on. */
      input: Text(160),
      output: Type.Optional(Type.Array(Text(160), { minItems: 1, maxItems: 6 })),
      /** What the plugin did to this call, shown under it. */
      note: Type.Optional(Text(160)),
    },
    closed,
  ),
);
/** The approval card Atd shows when the plugin asks before a call. */
const DemoAskSchema = step(
  'ask',
  Type.Object({ title: Text(120), reason: Text(200), allow: Text(30), deny: Text(30) }, closed),
);
/** A call the plugin refused. */
const DemoBlockedSchema = step(
  'blocked',
  Type.Object({ title: Text(120), reason: Text(200) }, closed),
);
/** A command offered in one of Atd's places, shown as the highlighted row of its menu. */
const DemoCommandSchema = step(
  'command',
  Type.Object({ title: Text(60), hint: Type.Optional(Text(80)) }, closed),
);
/** A notification banner on the Mac or, through a push service, on a phone. */
const DemoNotificationSchema = step(
  'notification',
  Type.Object(
    {
      title: Text(80),
      body: Text(160),
      device: Type.Optional(Type.Union([Type.Literal('mac'), Type.Literal('phone')])),
    },
    closed,
  ),
);
/** The plugin's menu bar item: its short text and what it means. */
const DemoStatusSchema = step('status', Type.Object({ text: Text(24), label: Text(80) }, closed));
/** A list Atd draws from the plugin's data, such as a host view or the home screen. */
const DemoListSchema = step(
  'list',
  Type.Object(
    {
      title: Text(60),
      rows: Type.Array(
        Type.Object(
          { title: Text(100), meta: Type.Optional(Text(80)), action: Type.Optional(Text(30)) },
          closed,
        ),
        { minItems: 1, maxItems: 5 },
      ),
    },
    closed,
  ),
);

const PluginDemoStepSchema = Type.Union([
  DemoUserSchema,
  DemoAgentSchema,
  DemoToolSchema,
  DemoAskSchema,
  DemoBlockedSchema,
  DemoCommandSchema,
  DemoNotificationSchema,
  DemoStatusSchema,
  DemoListSchema,
]);
export type PluginDemoStep = Static<typeof PluginDemoStepSchema>;

/** A scene of the plugin at work in Atd. Steps render in order, each revealed after the one before. */
const PluginDemoSchema = Type.Object(
  {
    /**
     * Where the scene plays: `panel` is Atd's task panel with a conversation, `desktop` the Mac's
     * menu bar with notifications, where a `list` is the plugin's list in Atd's panel over the
     * desktop (a status item click runs a command, never a native menu), and `home` the panel's
     * empty home screen before a task starts.
     */
    surface: Type.Union([Type.Literal('panel'), Type.Literal('desktop'), Type.Literal('home')]),
    /** One sentence saying what the scene shows, under it and as its accessible description. */
    caption: Text(160),
    steps: Type.Array(PluginDemoStepSchema, { minItems: 1, maxItems: 7 }),
  },
  closed,
);
export type PluginDemo = Static<typeof PluginDemoSchema>;

/** One thing the plugin lets you do, in the user's words. */
const PluginUseSchema = Type.Object({ title: Text(60), text: Text(200) }, closed);
export type PluginUse = Static<typeof PluginUseSchema>;

const PluginMarketLocaleSchema = Type.Object(
  {
    title: Text(40),
    /** The value in one line, for cards and the detail hero. */
    tagline: Text(70),
    /** One or two sentences for search results, SEO, `catalog.json` and `llms.txt`. */
    summary: Text(200),
    /** One or two short paragraphs, separated by a blank line. */
    overview: Text(900),
    uses: Type.Array(PluginUseSchema, { minItems: 3, maxItems: 4 }),
    /** Required unless the bundle contributes a theme, whose palettes the page previews itself. */
    demo: Type.Optional(PluginDemoSchema),
  },
  closed,
);

export const PluginMarketSchema = Type.Object(
  {
    category: PluginCategorySchema,
    order: Type.Integer({ minimum: 1 }),
    updated: IsoDate,
    /** The one plugin the hub features first; exactly one plugin sets it. */
    featured: Type.Optional(Type.Literal(true)),
    /** Per-shelf featured flag for Explore; independent of the single website hero card. */
    shelfFeatured: Type.Optional(Type.Boolean()),
    /** Overrides remote HTTP MCP auth detection for public or optional-OAuth endpoints. */
    authMode: Type.Optional(PluginAuthModeSchema),
    /** Optional brand icon key override in `packages/ui/src/assets/brands/marketplace.json`. */
    icon: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
    en: PluginMarketLocaleSchema,
    zh: PluginMarketLocaleSchema,
  },
  closed,
);
export type PluginMarket = Static<typeof PluginMarketSchema>;
