import { Type, type Static } from 'typebox';
import { ItemNameSchema } from '@atd/plugin-kit/model';
import { PluginIconSchema } from './plugin-icons.js';

/**
 * Host views (plugin-system plan T5, D19): the bounded view tree a plugin's view handler returns
 * and the host renders with `packages/ui` (in the quick panel's drill-down and the panel overlay),
 * and its event round trip, `POST /v1/plugins/:id/views/:view/events`. The tree is data only: no
 * markup, script or styling reaches the page. Limits (`host-view-events.ts`): at most
 * `HOST_VIEW_MAX_NODES` nodes, `HOST_VIEW_MAX_DEPTH` levels and `HOST_VIEW_MAX_TEXT_BYTES` of UTF-8
 * in any one text.
 */

export const HOST_VIEW_MAX_NODES = 500;
export const HOST_VIEW_MAX_DEPTH = 8;
export const HOST_VIEW_MAX_TEXT_BYTES = 8 * 1024;
/** Operations one patch may carry. */
export const HOST_VIEW_MAX_PATCH_OPS = 100;

/** Any text; its UTF-8 size is checked against `HOST_VIEW_MAX_TEXT_BYTES` by the limit check. */
const Text = Type.String({ maxLength: HOST_VIEW_MAX_TEXT_BYTES });
/** A label: a title, a button, a placeholder. */
const Label = Type.String({ minLength: 1, maxLength: 256 });
/** A plugin-chosen id of a section, item or action, unique among its siblings. */
export const HostViewKeySchema = Type.String({ minLength: 1, maxLength: 128 });
const Key = HostViewKeySchema;

const leafActionFields = {
  title: Label,
  icon: Type.Optional(PluginIconSchema),
  /** Drawn as destructive (a menu's red row); the host still asks nothing before it runs. */
  destructive: Type.Optional(Type.Boolean()),
};

/**
 * What an action does: send the plugin an `action` event (`event`), copy text, open an http(s)
 * link in the browser, push another of the plugin's views (`push`, whose `load` gets `argument`),
 * or open a submenu of further actions (`menu`).
 */
export const HostViewActionSchema = Type.Cyclic(
  {
    HostViewAction: Type.Union([
      Type.Object(
        { kind: Type.Literal('event'), id: Key, ...leafActionFields },
        { additionalProperties: false },
      ),
      Type.Object(
        { kind: Type.Literal('copy'), text: Text, ...leafActionFields },
        { additionalProperties: false },
      ),
      Type.Object(
        {
          kind: Type.Literal('url'),
          url: Type.String({ maxLength: 2048, pattern: '^https?://' }),
          ...leafActionFields,
        },
        { additionalProperties: false },
      ),
      Type.Object(
        {
          kind: Type.Literal('push'),
          view: ItemNameSchema,
          argument: Type.Optional(Text),
          ...leafActionFields,
        },
        { additionalProperties: false },
      ),
      Type.Object(
        {
          kind: Type.Literal('menu'),
          actions: Type.Array(Type.Ref('HostViewAction'), { minItems: 1, maxItems: 32 }),
          ...leafActionFields,
        },
        { additionalProperties: false },
      ),
    ]),
  },
  'HostViewAction',
);
export type HostViewAction = Static<typeof HostViewActionSchema>;

/** Actions of an item, a node or the view; the first is the primary one (Return, a click). */
const Actions = Type.Optional(Type.Array(HostViewActionSchema, { maxItems: 32 }));

/** A short trailing text on a list or grid item (a count, a date, a status). */
export const HostViewAccessorySchema = Type.Object(
  { text: Label, tooltip: Type.Optional(Label) },
  { additionalProperties: false },
);
export type HostViewAccessory = Static<typeof HostViewAccessorySchema>;

export const HostViewItemSchema = Type.Object(
  {
    id: Key,
    title: Label,
    subtitle: Type.Optional(Text),
    icon: Type.Optional(PluginIconSchema),
    accessories: Type.Optional(Type.Array(HostViewAccessorySchema, { maxItems: 4 })),
    /** Extra words host filtering matches besides the title and subtitle. */
    keywords: Type.Optional(Type.Array(Label, { maxItems: 16 })),
    actions: Actions,
  },
  { additionalProperties: false },
);
export type HostViewItem = Static<typeof HostViewItemSchema>;

export const HostViewSectionSchema = Type.Object(
  {
    id: Key,
    title: Type.Optional(Label),
    items: Type.Array(HostViewItemSchema, { maxItems: HOST_VIEW_MAX_NODES }),
  },
  { additionalProperties: false },
);
export type HostViewSection = Static<typeof HostViewSectionSchema>;

const collectionFields = {
  sections: Type.Array(HostViewSectionSchema, { maxItems: 64 }),
  searchPlaceholder: Type.Optional(Label),
  /**
   * Who filters as the user types: the host, over titles, subtitles and keywords (absent), or the
   * plugin (`plugin`), which gets `search` events and answers with a new tree or a patch.
   */
  filtering: Type.Optional(Type.Literal('plugin')),
  /** More results are on their way; the host shows progress over the current ones. */
  loading: Type.Optional(Type.Boolean()),
};

/** One metadata row of a detail. */
export const HostViewMetadataSchema = Type.Object(
  { label: Label, text: Text },
  { additionalProperties: false },
);

/** The node a view shows, discriminated by `type`. */
export const HostViewNodeSchema = Type.Union([
  Type.Object({ type: Type.Literal('list'), ...collectionFields }, { additionalProperties: false }),
  Type.Object(
    {
      type: Type.Literal('grid'),
      columns: Type.Optional(Type.Integer({ minimum: 2, maximum: 6 })),
      ...collectionFields,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal('detail'),
      /** CommonMark with GFM tables, rendered like an answer's Markdown, without raw HTML. */
      markdown: Text,
      metadata: Type.Optional(Type.Array(HostViewMetadataSchema, { maxItems: 32 })),
      actions: Actions,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal('form'),
      /** A JSON Schema (draft 2020-12) object whose properties are the fields. */
      schema: Type.Record(Type.String(), Type.Unknown()),
      values: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
      submitLabel: Type.Optional(Label),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal('empty'),
      title: Label,
      description: Type.Optional(Text),
      icon: Type.Optional(PluginIconSchema),
      actions: Actions,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal('error'),
      title: Type.Optional(Label),
      reason: Type.Optional(Text),
      /** Offer Retry, which sends `refresh`. */
      retry: Type.Optional(Type.Boolean()),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    { type: Type.Literal('loading'), label: Type.Optional(Label) },
    { additionalProperties: false },
  ),
]);
export type HostViewNode = Static<typeof HostViewNodeSchema>;
export type HostViewNodeType = HostViewNode['type'];

/** A whole view: its title in the host's header, its node, and actions for the whole view. */
export const HostViewTreeSchema = Type.Object(
  { title: Type.Optional(Label), node: HostViewNodeSchema, actions: Actions },
  { additionalProperties: false },
);
export type HostViewTree = Static<typeof HostViewTreeSchema>;

/**
 * An incremental change to the list or grid on screen: insert or replace items by id within a
 * section (before `before`, else at its end), remove items by id from any section, or insert or
 * replace a whole section by id (before `before`, else last), or remove one.
 */
export const HostViewPatchOpSchema = Type.Union([
  Type.Object(
    {
      op: Type.Literal('upsertItems'),
      section: Key,
      items: Type.Array(HostViewItemSchema, { minItems: 1, maxItems: HOST_VIEW_MAX_NODES }),
      before: Type.Optional(Key),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    { op: Type.Literal('removeItems'), ids: Type.Array(Key, { minItems: 1, maxItems: 500 }) },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      op: Type.Literal('upsertSection'),
      section: HostViewSectionSchema,
      before: Type.Optional(Key),
    },
    { additionalProperties: false },
  ),
  Type.Object({ op: Type.Literal('removeSection'), id: Key }, { additionalProperties: false }),
  Type.Object(
    { op: Type.Literal('setLoading'), loading: Type.Boolean() },
    { additionalProperties: false },
  ),
]);
export type HostViewPatchOp = Static<typeof HostViewPatchOpSchema>;
