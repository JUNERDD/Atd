import { Type, type Static } from 'typebox';
import { ItemNameSchema } from '@atd/plugin-kit/model';
import { PluginIconSchema, SfSymbolNameSchema } from './plugin-icons.js';
import { PluginIdSchema } from './plugins.js';
import { ContributionSlotIdSchema, LayoutKeySchema, SlotEntryIdSchema } from './ui-slots.js';
import { AppLanguageSchema } from './workspace.js';

/**
 * `GET /v1/ui/contributions` (plugin-system plan T5.3): every contribution slot's entries, merged
 * from the host's built-ins and enabled plugins' commands, in their arranged order, with plugin text
 * resolved for one language and icons normalized. Clients read it again after a `contributions`
 * invalidation (plugins, commands or the `layout` and `language` settings changed).
 */

/** `?lang=`: the language plugin text resolves in; absent means the service's language setting. */
export const UiContributionsQuerySchema = Type.Object(
  { lang: Type.Optional(AppLanguageSchema) },
  { additionalProperties: false },
);
export type UiContributionsQuery = Static<typeof UiContributionsQuerySchema>;

const entryFields = {
  /** `builtin.<name>` or `<plugin>:<item>`. */
  id: SlotEntryIdSchema,
  /** `<slot>:<id>`: what the `layout` setting's `hidden` and a plugin's `layout.hide` name. */
  key: LayoutKeySchema,
  /**
   * Whether the host leaves the entry out: the user hid it, or an enabled plugin's layout hid a
   * built-in the user has not shown again. The Interface layout page still lists it, switched off.
   */
  hidden: Type.Boolean(),
};

/** One of the host's own entries; the host draws it as it always has, under its built-in name. */
export const ContributionBuiltinEntrySchema = Type.Object(
  {
    kind: Type.Literal('builtin'),
    ...entryFields,
    /** The name the host component uses (`model`, `copyMarkdown`). */
    name: Type.String({ minLength: 1, maxLength: 64 }),
    /** False for a fixed entry: always shown, where it is, with no handle or switch. */
    hideable: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type ContributionBuiltinEntry = Static<typeof ContributionBuiltinEntrySchema>;

/**
 * How a command entry runs: `prompt` and `runtime` through `POST /v1/commands/:commandId/run`;
 * `view` by opening the plugin's view `view` (`POST /v1/plugins/:pluginId/views/:view/events`).
 */
export const ContributionHandlerSchema = Type.Union([
  Type.Literal('prompt'),
  Type.Literal('runtime'),
  Type.Literal('view'),
]);
export type ContributionHandler = Static<typeof ContributionHandlerSchema>;

/** An enabled plugin command placed in the slot. */
export const ContributionCommandEntrySchema = Type.Object(
  {
    kind: Type.Literal('command'),
    ...entryFields,
    pluginId: PluginIdSchema,
    /** The plugin's display name, for its source badge, tooltip line and menu suffix. */
    pluginName: Type.String({ minLength: 1, maxLength: 256 }),
    /** The service command id (`/v1/commands`). */
    commandId: Type.String({ minLength: 1, maxLength: 128 }),
    title: Type.String({ minLength: 1, maxLength: 256 }),
    /** May be empty. */
    description: Type.String({ maxLength: 4000 }),
    /** Absent without a usable icon; the host shows the plugin's initial badge. */
    icon: Type.Optional(PluginIconSchema),
    symbol: Type.Optional(SfSymbolNameSchema),
    handler: ContributionHandlerSchema,
    /** The view a `view` handler opens, one of the plugin's own. */
    view: Type.Optional(ItemNameSchema),
  },
  { additionalProperties: false },
);
export type ContributionCommandEntry = Static<typeof ContributionCommandEntrySchema>;

export const ContributionEntrySchema = Type.Union([
  ContributionBuiltinEntrySchema,
  ContributionCommandEntrySchema,
]);
export type ContributionEntry = Static<typeof ContributionEntrySchema>;

export const SlotContributionsSchema = Type.Object(
  {
    slot: ContributionSlotIdSchema,
    /** Every entry, hidden ones included, in the order the host shows them. */
    entries: Type.Array(ContributionEntrySchema),
    /** The plugin whose layout arranges the slot, while the user has not ordered it. */
    arrangedBy: Type.Optional(PluginIdSchema),
    /** Whether the user's own choices touch the slot, so "Restore plugin defaults" has work. */
    customized: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type SlotContributions = Static<typeof SlotContributionsSchema>;

export const UiContributionsResponseSchema = Type.Object(
  {
    language: AppLanguageSchema,
    /** One per contribution slot, in `CONTRIBUTION_SLOTS` order. */
    slots: Type.Array(SlotContributionsSchema),
  },
  { additionalProperties: false },
);
export type UiContributionsResponse = Static<typeof UiContributionsResponseSchema>;
