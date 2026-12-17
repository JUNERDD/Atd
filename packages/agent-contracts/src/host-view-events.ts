import { Type, type Static } from 'typebox';
import { Identifier } from './identifiers.js';
import { PluginRevisionSchema } from './plugin-revisions.js';
import {
  HOST_VIEW_MAX_DEPTH,
  HOST_VIEW_MAX_NODES,
  HOST_VIEW_MAX_PATCH_OPS,
  HOST_VIEW_MAX_TEXT_BYTES,
  HostViewKeySchema,
  HostViewPatchOpSchema,
  HostViewTreeSchema,
  type HostViewAction,
  type HostViewItem,
  type HostViewPatchOp,
  type HostViewSection,
  type HostViewTree,
} from './host-views.js';
import { SlotSubjectSchema } from './ui-slots.js';

/**
 * The host view round trip (plugin-system plan T5.6): the events the host sends a plugin's view
 * handler through `POST /v1/plugins/:id/views/:view/events`, what the handler answers, and the
 * limit check the service applies to that answer before the host sees it.
 */

/** What opened the view: the item menu's subject, the text it acts on, a mention query, a push. */
export const HostViewContextSchema = Type.Object(
  {
    subject: Type.Optional(SlotSubjectSchema),
    /** The selection, the turn's answer or the composer text, as the slot hands it. */
    text: Type.Optional(Type.String({ maxLength: 100_000 })),
    /** What the user typed after `@` in a `mention` group. */
    query: Type.Optional(Type.String({ maxLength: 1024 })),
    /** A `push` action's `argument`. */
    argument: Type.Optional(Type.String({ maxLength: HOST_VIEW_MAX_TEXT_BYTES })),
  },
  { additionalProperties: false },
);
export type HostViewContext = Static<typeof HostViewContextSchema>;

const Key = HostViewKeySchema;

/**
 * An event: the view opened (`load`), Retry or a plugin `views.refresh` asked for it again
 * (`refresh`), the search text changed under plugin filtering (`search`), an `event` action ran on
 * the view or an item (`action`), or the form was submitted (`submit`).
 */
export const HostViewEventSchema = Type.Union([
  Type.Object(
    { type: Type.Literal('load'), context: Type.Optional(HostViewContextSchema) },
    { additionalProperties: false },
  ),
  Type.Object({ type: Type.Literal('refresh') }, { additionalProperties: false }),
  Type.Object(
    { type: Type.Literal('search'), query: Type.String({ maxLength: 1024 }) },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal('action'),
      action: Key,
      item: Type.Optional(Key),
      section: Type.Optional(Key),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal('submit'),
      values: Type.Record(Type.String(), Type.Unknown()),
      action: Type.Optional(Key),
    },
    { additionalProperties: false },
  ),
]);
export type HostViewEvent = Static<typeof HostViewEventSchema>;

/**
 * The route's body. `instance` is the host's id for one open view, the same for every event while
 * it stays open, so the plugin can keep state per instance.
 */
export const HostViewEventRequestSchema = Type.Object(
  {
    instance: Identifier,
    event: HostViewEventSchema,
    expectedRevision: Type.Optional(PluginRevisionSchema),
  },
  { additionalProperties: false },
);
export type HostViewEventRequest = Static<typeof HostViewEventRequestSchema>;

const effects = {
  /** A short confirmation or failure the host shows as a toast. */
  toast: Type.Optional(
    Type.Object(
      {
        title: Type.String({ minLength: 1, maxLength: 256 }),
        failure: Type.Optional(Type.Boolean()),
      },
      { additionalProperties: false },
    ),
  ),
  /** Close the view after applying the answer (after a submit, say). */
  close: Type.Optional(Type.Boolean()),
};

const TreeAnswer = Type.Object(
  { kind: Type.Literal('tree'), tree: HostViewTreeSchema, ...effects },
  { additionalProperties: false },
);
const PatchAnswer = Type.Object(
  {
    kind: Type.Literal('patch'),
    ops: Type.Array(HostViewPatchOpSchema, { minItems: 1, maxItems: HOST_VIEW_MAX_PATCH_OPS }),
    ...effects,
  },
  { additionalProperties: false },
);
const NoneAnswer = Type.Object(
  { kind: Type.Literal('none'), ...effects },
  { additionalProperties: false },
);

/** What a plugin's view handler returns: a new tree, a patch to the list or grid, or nothing. */
export const HostViewOutputSchema = Type.Union([TreeAnswer, PatchAnswer, NoneAnswer]);
export type HostViewOutput = Static<typeof HostViewOutputSchema>;

/** Why the service refused a handler's answer; the host shows its view error with Retry. */
export const HostViewInvalidReasonSchema = Type.Union([
  /** More than `HOST_VIEW_MAX_NODES` nodes. */
  Type.Literal('nodes'),
  /** Deeper than `HOST_VIEW_MAX_DEPTH`. */
  Type.Literal('depth'),
  /** Not a view tree, patch or `none`, or a text over `HOST_VIEW_MAX_TEXT_BYTES`. */
  Type.Literal('invalid'),
]);
export type HostViewInvalidReason = Static<typeof HostViewInvalidReasonSchema>;

/** The route's answer: the handler's, or why it was refused (`message` is for logs and tooltips). */
export const HostViewEventResponseSchema = Type.Union([
  TreeAnswer,
  PatchAnswer,
  NoneAnswer,
  Type.Object(
    {
      kind: Type.Literal('invalid'),
      reason: HostViewInvalidReasonSchema,
      message: Type.String({ maxLength: 1000 }),
    },
    { additionalProperties: false },
  ),
]);
export type HostViewEventResponse = Static<typeof HostViewEventResponseSchema>;

export interface HostViewLimitFailure {
  readonly reason: HostViewInvalidReason;
  readonly message: string;
}

/**
 * Counts what the host lays out: the view's node at depth 1, then its sections, metadata rows and
 * actions at depth 2, items at 3, and their accessories and actions below, each submenu one deeper.
 */
class Census {
  nodes = 0;
  depth = 0;
  visit(depth: number, count = 1): void {
    if (count === 0) return;
    this.nodes += count;
    this.depth = Math.max(this.depth, depth);
  }
  actions(actions: readonly HostViewAction[] | undefined, depth: number): void {
    for (const action of actions ?? []) {
      this.visit(depth);
      if (action.kind === 'menu') this.actions(action.actions, depth + 1);
    }
  }
  item(item: HostViewItem, depth: number): void {
    this.visit(depth);
    this.visit(depth + 1, item.accessories?.length ?? 0);
    this.actions(item.actions, depth + 1);
  }
  section(section: HostViewSection, depth: number): void {
    this.visit(depth);
    for (const item of section.items) this.item(item, depth + 1);
  }
  tree(tree: HostViewTree): void {
    this.visit(1);
    this.actions(tree.actions, 2);
    const node = tree.node;
    if (node.type === 'list' || node.type === 'grid') {
      for (const section of node.sections) this.section(section, 2);
    }
    if (node.type === 'detail') this.visit(2, node.metadata?.length ?? 0);
    if (node.type === 'detail' || node.type === 'empty') this.actions(node.actions, 2);
  }
  patch(ops: readonly HostViewPatchOp[]): void {
    for (const op of ops) {
      if (op.op === 'upsertItems') for (const item of op.items) this.item(item, 3);
      if (op.op === 'upsertSection') this.section(op.section, 2);
    }
  }
}

/** UTF-8 size of a string, counted by code point (the package has no `TextEncoder` types). */
function utf8Bytes(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

function largestText(value: unknown): number {
  if (typeof value === 'string') return utf8Bytes(value);
  if (typeof value !== 'object' || value === null) return 0;
  let largest = 0;
  for (const child of Object.values(value)) largest = Math.max(largest, largestText(child));
  return largest;
}

/**
 * Checks a handler's answer the schema already accepted against the host view limits. A patch is
 * checked on its own; the host checks the patched tree's node count when it applies it.
 */
export function checkHostViewLimits(answer: HostViewOutput): HostViewLimitFailure | undefined {
  const census = new Census();
  if (answer.kind === 'tree') census.tree(answer.tree);
  if (answer.kind === 'patch') census.patch(answer.ops);
  if (census.nodes > HOST_VIEW_MAX_NODES) {
    return {
      reason: 'nodes',
      message: `The view has ${census.nodes} nodes; at most ${HOST_VIEW_MAX_NODES} are shown.`,
    };
  }
  if (census.depth > HOST_VIEW_MAX_DEPTH) {
    return {
      reason: 'depth',
      message: `The view is ${census.depth} levels deep; at most ${HOST_VIEW_MAX_DEPTH} are shown.`,
    };
  }
  const text = largestText(answer);
  if (text > HOST_VIEW_MAX_TEXT_BYTES) {
    return {
      reason: 'invalid',
      message: `A text of the view has ${text} bytes; at most ${HOST_VIEW_MAX_TEXT_BYTES} are allowed.`,
    };
  }
  return undefined;
}
