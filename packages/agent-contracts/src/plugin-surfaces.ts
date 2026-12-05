import {
  FunctionNameSchema,
  ITEM_NAME_PATTERN,
  ItemNameSchema,
  SurfaceMaterialSchema,
  SurfaceTypeSchema,
  SurfaceWindowSchema,
  type SurfaceMaterial,
  type SurfaceType,
  type SurfaceWindow,
} from '@atd/plugin-kit/model';
import { Type, type Static } from 'typebox';
import { DataStoreIdSchema, RUNTIME_ID_PATTERN, RuntimeIdSchema } from './app-identity.js';
import { CapabilityOpIdSchema } from './capabilities.js';
import { Identifier } from './identifiers.js';
import { PLUGIN_REVISION_PATTERN, PluginRevisionSchema } from './plugin-revisions.js';
import { PluginIdSchema } from './plugins.js';
import { VIEW_SCHEME, type ViewTheme } from './views.js';

/**
 * Plugin surfaces (plugin-system plan T6, decision C36): HTML documents a plugin ships that the
 * host shows in a sandbox. Embedded types (`EMBEDDED_SURFACE_TYPES`) are framed by a renderer page
 * at the view origin, `ai-view://plugin/<runtimeId>/<revision>/<surface>`, under the generative
 * view document's CSP and headers; standalone types (`STANDALONE_SURFACE_TYPES`) open in a native
 * window the shell hosts like a user app (`PluginSurfaceHost`). A surface reaches its plugin only
 * through the service: capability ops, runtime `api` functions and `send` by invoke, and runtime
 * publications by channel (an `invalidate {scope: 'pluginSurfaces', pluginId, channel}`, then a
 * read). Its identity always comes from the host (the frame element or the shell's registry),
 * never from what the document says.
 */

/** The view-origin host of plugin documents (`ai-view://plugin/…`). */
export const PLUGIN_SURFACE_HOST = 'plugin';
/** Largest surface document the service serves (R1 answers 413 above it). */
export const PLUGIN_SURFACE_DOCUMENT_MAX_BYTES = 2 * 1024 * 1024;
/** Largest invoke request body (C8). */
export const PLUGIN_SURFACE_INVOKE_MAX_BYTES = 4 * 1024 * 1024;
/** Largest channel value the service keeps; a larger publication is not kept. */
export const PLUGIN_CHANNEL_DATA_MAX_BYTES = 4 * 1024 * 1024;

/** Types a renderer page frames; the document route serves only these. */
export const EMBEDDED_SURFACE_TYPES = [
  'toolRenderer',
  'settings',
  'overlay',
  'homeEmpty',
] as const satisfies readonly SurfaceType[];
export type EmbeddedSurfaceType = (typeof EMBEDDED_SURFACE_TYPES)[number];

/** Types the shell opens in a native window of their own; the host route serves only these. */
export const STANDALONE_SURFACE_TYPES = [
  'window',
  'panel',
] as const satisfies readonly SurfaceType[];
export type StandaloneSurfaceType = (typeof STANDALONE_SURFACE_TYPES)[number];

export function isStandaloneSurfaceType(type: SurfaceType): type is StandaloneSurfaceType {
  return type === 'window' || type === 'panel';
}

/** One plugin document: a surface of a plugin as one revision froze it. */
export const PluginSurfaceRefSchema = Type.Object(
  { pluginId: RuntimeIdSchema, revision: PluginRevisionSchema, surface: ItemNameSchema },
  { additionalProperties: false },
);
export type PluginSurfaceRef = Static<typeof PluginSurfaceRefSchema>;

const DOCUMENT_SCHEME = `${VIEW_SCHEME}://`;
const RUNTIME_ID = new RegExp(RUNTIME_ID_PATTERN);
const REVISION = new RegExp(PLUGIN_REVISION_PATTERN);
const SURFACE_NAME = new RegExp(ITEM_NAME_PATTERN);

/**
 * A plugin document's URL: `ai-view://plugin/<runtimeId>/<revision>/<surface>?theme=…&lang=…`.
 * Every segment of a valid ref is plain ASCII, so none is encoded. Like a view's, the query only
 * seeds the first paint; later theme and locale changes arrive through the protocol.
 */
export function pluginSurfaceDocumentUrl(
  ref: PluginSurfaceRef,
  context: { theme: ViewTheme; lang: string },
): string {
  const query = new URLSearchParams({ theme: context.theme, lang: context.lang });
  const path = `${ref.pluginId}/${ref.revision}/${ref.surface}`;
  return `${DOCUMENT_SCHEME}${PLUGIN_SURFACE_HOST}/${path}?${query.toString()}`;
}

/**
 * The plugin document a URL names, or null. The scheme matches in any case; the host must be
 * exactly `plugin` (so no user, password or port); the path exactly three raw segments with no
 * `%` (nothing is decoded) that pass the runtime id, revision and item name patterns. The query
 * and fragment belong to the page and are ignored. Swift's `PluginSurfaceOrigin` follows the same
 * rules and fixtures.
 */
export function parsePluginSurfaceDocumentUrl(url: string): PluginSurfaceRef | null {
  if (url.slice(0, DOCUMENT_SCHEME.length).toLowerCase() !== DOCUMENT_SCHEME) return null;
  const rest = url.slice(DOCUMENT_SCHEME.length);
  const end = rest.search(/[?#]/);
  const location = end === -1 ? rest : rest.slice(0, end);
  if (location.includes('%')) return null;
  const [host, pluginId, revision, surface, ...extra] = location.split('/');
  if (host !== PLUGIN_SURFACE_HOST || extra.length > 0) return null;
  if (pluginId === undefined || revision === undefined || surface === undefined) return null;
  return RUNTIME_ID.test(pluginId) && REVISION.test(revision) && SURFACE_NAME.test(surface)
    ? { pluginId, revision, surface }
    : null;
}

/**
 * R1, shell only: an embedded surface's document as `text/html; charset=utf-8`, `no-store`. 404
 * for an unknown plugin, revision or surface or a standalone type; 409 when the plugin or surface
 * is off or the engine is blocked; 413 over `PLUGIN_SURFACE_DOCUMENT_MAX_BYTES`; 422 when the
 * document is unusable. The shell adds the view document's CSP and headers.
 */
export const PLUGIN_SURFACE_DOCUMENT_ROUTE =
  '/v1/plugins/:id/revisions/:revision/surfaces/:surface/document';

export function pluginSurfaceDocumentPath(ref: PluginSurfaceRef): string {
  return `/v1/plugins/${ref.pluginId}/revisions/${ref.revision}/surfaces/${ref.surface}/document`;
}

/** R2, renderer: `PluginSurfaceDescription`; `?revision=` names one, else the active revision. */
export const PLUGIN_SURFACE_DESCRIBE_ROUTE = '/v1/plugins/:id/surfaces/:surface/describe';
/** R3, renderer (and the shell for standalone hosts): `PluginSurfaceInvokeRequest` → `{value}`. */
export const PLUGIN_SURFACE_INVOKE_ROUTE = '/v1/plugins/:id/surfaces/:surface/invoke';
/** R4, renderer: a channel's last value, `PluginChannelRead`. */
export const PLUGIN_CHANNEL_ROUTE = '/v1/plugins/:id/channels/:channel';
/** R5, shell: how to host a standalone surface, `PluginSurfaceHost`. */
export const PLUGIN_SURFACE_HOST_ROUTE = '/v1/plugins/:id/surfaces/:surface/host';
/** R6, shell: a runtime `api` call for a standalone surface (JSON, or NDJSON when accepted). */
export const PLUGIN_SURFACE_API_ROUTE = '/v1/plugins/:id/surfaces/:surface/api/:name';
/** R7, shell: the runtime's pushes to a standalone surface, as server-sent events. */
export const PLUGIN_SURFACE_EVENTS_ROUTE = '/v1/plugins/:id/surfaces/:surface/events';

export const PluginSurfaceDescribeQuerySchema = Type.Object(
  { revision: Type.Optional(PluginRevisionSchema) },
  { additionalProperties: false },
);
export type PluginSurfaceDescribeQuery = Static<typeof PluginSurfaceDescribeQuerySchema>;

/**
 * Whether a renderer may mount the document: `ready`; `tooLarge` (over the document limit);
 * `invalid` (unusable document); `unavailable` (the plugin or surface is off, its engine is
 * blocked, or the revision was collected).
 */
export const PluginSurfaceStateSchema = Type.Union([
  Type.Literal('ready'),
  Type.Literal('tooLarge'),
  Type.Literal('invalid'),
  Type.Literal('unavailable'),
]);
export type PluginSurfaceState = Static<typeof PluginSurfaceStateSchema>;

/** Display text a service resolved for the current language. */
const DisplayText = Type.String({ minLength: 1, maxLength: 4000 });

/** R2's answer; a frame's HTTP status is invisible to the renderer, so it mounts only `ready`. */
export const PluginSurfaceDescriptionSchema = Type.Object(
  {
    pluginId: PluginIdSchema,
    pluginName: Type.String({ minLength: 1, maxLength: 256 }),
    surface: ItemNameSchema,
    type: SurfaceTypeSchema,
    title: Type.Optional(DisplayText),
    revision: PluginRevisionSchema,
    state: PluginSurfaceStateSchema,
    /** The document's size in bytes, when it was read. */
    bytes: Type.Optional(Type.Integer({ minimum: 0 })),
  },
  { additionalProperties: false },
);
export type PluginSurfaceDescription = Static<typeof PluginSurfaceDescriptionSchema>;

/**
 * What an invoke reaches: a capability op through the broker (as the `plugin-surface` caller), a
 * runtime `api` function, or the runtime's `surface` event (`send`, data in `input`).
 */
export const PluginSurfaceCapabilityTargetSchema = Type.Object(
  { kind: Type.Literal('capability'), op: CapabilityOpIdSchema },
  { additionalProperties: false },
);
export const PluginSurfaceApiTargetSchema = Type.Object(
  { kind: Type.Literal('api'), name: FunctionNameSchema },
  { additionalProperties: false },
);
export const PluginSurfaceInvokeTargetSchema = Type.Union([
  PluginSurfaceCapabilityTargetSchema,
  PluginSurfaceApiTargetSchema,
  Type.Object({ kind: Type.Literal('send') }, { additionalProperties: false }),
]);
export type PluginSurfaceInvokeTarget = Static<typeof PluginSurfaceInvokeTargetSchema>;

/** R3's body. The route builds the caller from its path, never from the body. */
export const PluginSurfaceInvokeRequestSchema = Type.Object(
  {
    /** The host's id for one mounted copy of the surface. */
    instance: Identifier,
    /** The revision the instance shows; absent for the active one. */
    revision: Type.Optional(PluginRevisionSchema),
    target: PluginSurfaceInvokeTargetSchema,
    input: Type.Optional(Type.Unknown()),
    /** Host-provided context: the task a tool renderer's transcript belongs to. */
    context: Type.Optional(
      Type.Object({ taskId: Type.Optional(Identifier) }, { additionalProperties: false }),
    ),
  },
  { additionalProperties: false },
);
export type PluginSurfaceInvokeRequest = Static<typeof PluginSurfaceInvokeRequestSchema>;

export const PluginSurfaceInvokeResponseSchema = Type.Object(
  { value: Type.Unknown() },
  { additionalProperties: false },
);
export type PluginSurfaceInvokeResponse = Static<typeof PluginSurfaceInvokeResponseSchema>;

/** R4's answer: the channel's last value (null before any) and its sequence number. */
export const PluginChannelReadSchema = Type.Object(
  { data: Type.Unknown(), seq: Type.Integer({ minimum: 0 }) },
  { additionalProperties: false },
);
export type PluginChannelRead = Static<typeof PluginChannelReadSchema>;

/** R5's answer: everything the shell needs to open a standalone surface like a user app. */
export const PluginSurfaceHostSchema = Type.Object(
  {
    runtimeId: RuntimeIdSchema,
    pluginName: Type.String({ minLength: 1, maxLength: 256 }),
    revision: PluginRevisionSchema,
    surface: ItemNameSchema,
    type: Type.Union([Type.Literal('window'), Type.Literal('panel')]),
    title: DisplayText,
    /** The absolute directory inside the revision that holds the document. */
    webRoot: Type.String({ minLength: 1, maxLength: 4096 }),
    /** The document's file name inside `webRoot`. */
    entry: Type.String({ minLength: 1, maxLength: 255 }),
    /** One per plugin, service-owned; migrated apps keep their existing id. */
    dataStoreId: DataStoreIdSchema,
    window: SurfaceWindowSchema,
    material: SurfaceMaterialSchema,
  },
  { additionalProperties: false },
);
export type PluginSurfaceHost = Static<typeof PluginSurfaceHostSchema>;

/**
 * The size a standalone surface opens at when its manifest names none: the user-app template's
 * window. A manifest's `window` replaces it; an absent minimum takes the default, and a minimum
 * larger than the size is lowered to it (the apps' rule).
 */
export const PLUGIN_SURFACE_WINDOW_DEFAULT = {
  width: 720,
  height: 612,
  minWidth: 420,
  minHeight: 412,
} as const satisfies Required<SurfaceWindow>;

/** `window` surfaces are opaque like app windows; `panel` surfaces float on glass. */
export const PLUGIN_SURFACE_MATERIAL_DEFAULT = {
  window: 'opaque',
  panel: 'glass',
} as const satisfies Record<StandaloneSurfaceType, SurfaceMaterial>;

export function pluginSurfaceWindow(window: SurfaceWindow | undefined): Required<SurfaceWindow> {
  const { width, height } = window ?? PLUGIN_SURFACE_WINDOW_DEFAULT;
  const minWidth = window?.minWidth ?? PLUGIN_SURFACE_WINDOW_DEFAULT.minWidth;
  const minHeight = window?.minHeight ?? PLUGIN_SURFACE_WINDOW_DEFAULT.minHeight;
  return {
    width,
    height,
    minWidth: Math.min(minWidth, width),
    minHeight: Math.min(minHeight, height),
  };
}

export function pluginSurfaceMaterial(
  type: StandaloneSurfaceType,
  material: SurfaceMaterial | undefined,
): SurfaceMaterial {
  return material ?? PLUGIN_SURFACE_MATERIAL_DEFAULT[type];
}
