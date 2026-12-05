import { Type, type Static, type TSchema } from 'typebox';
import {
  FunctionNameSchema,
  HookEventSchema,
  HookModeSchema,
  ItemNameSchema,
} from '@atd/plugin-kit/model';
import { AppApiNameSchema, AppErrorSchema, RuntimeIdSchema } from './app-identity.js';
import { AppEventChannelSchema } from './apps.js';
import { CapabilityErrorSchema, CapabilityOpIdSchema } from './capabilities.js';
import { CAPABILITY_DEFAULT_MAX_BYTES } from './capabilities-descriptors.js';
import {
  WidgetConfigSchema,
  WidgetDeclSchema,
  WidgetFamilySchema,
  WidgetIdSchema,
} from './widgets.js';

/**
 * IPC v2 (plan T3.2): messages between the service (parent) and one runtime child, a plugin
 * runtime or an app backend, which run the same app-kit bootstrap. Node's `child_process` IPC
 * channel with JSON serialization (bytes travel as `{"$atd:bytes": base64}`). Each side validates
 * every message it receives against its union and never sends one over `MAX_IPC_MESSAGE_BYTES`:
 * the request such a message belongs to fails with `payload_too_large` on the side that asked.
 *
 * Ids are unique per sender: the parent numbers its `call`, `hook` and `widget` requests, the
 * child its `capCall` and `subscribe` requests; answers and cancels reuse the request's id.
 */

export const RUNTIME_PROTOCOL_VERSION = 2;
/** The child's identity (`RuntimeId`), set by the parent's spawn. */
export const RUNTIME_ID_ENV = 'ATD_RUNTIME_ID';
/** Also set, to the same value, for app backends: the name app-kit v1 read. */
export const LEGACY_APP_ID_ENV = 'ATD_APP_ID';

/** Largest serialized message either side sends: the plugin transport bound (C8). */
export const MAX_IPC_MESSAGE_BYTES = CAPABILITY_DEFAULT_MAX_BYTES;
export const IpcIdSchema = Type.String({ minLength: 1, maxLength: 64 });

const Message = <P extends Record<string, TSchema>>(properties: P) =>
  Type.Object(properties, { additionalProperties: false });

/**
 * What a `call` runs: a function the runtime registered. `api` functions back app pages and
 * plugin surfaces; `command` and `trigger` name the exported function a manifest command
 * (`handler.fn`) or trigger (`fn`) runs; `tool` and `view` name the manifest item.
 */
export const RuntimeCallTargetSchema = Type.Union([
  Message({ kind: Type.Literal('api'), name: AppApiNameSchema }),
  Message({ kind: Type.Literal('command'), name: FunctionNameSchema }),
  Message({ kind: Type.Literal('tool'), name: ItemNameSchema }),
  Message({ kind: Type.Literal('view'), name: ItemNameSchema }),
  Message({ kind: Type.Literal('trigger'), name: FunctionNameSchema }),
]);
export type RuntimeCallTarget = Static<typeof RuntimeCallTargetSchema>;
export type RuntimeCallKind = RuntimeCallTarget['kind'];

/**
 * The functions a runtime registered, as its `ready` reports them. The service compares them with
 * the manifest before the runtime serves anything: a command, tool, hook, view or trigger the
 * manifest does not declare fails the start (`runtime_registry_mismatch`). `api` functions and
 * widgets have no manifest declaration.
 */
export const RuntimeRegistrySchema = Type.Object(
  {
    api: Type.Array(AppApiNameSchema, { maxItems: 256 }),
    commands: Type.Array(FunctionNameSchema, { maxItems: 256 }),
    tools: Type.Array(ItemNameSchema, { maxItems: 256 }),
    /** Hook events; the mode each runs in is the manifest's. */
    hooks: Type.Array(HookEventSchema, { maxItems: 32 }),
    views: Type.Array(ItemNameSchema, { maxItems: 256 }),
    triggers: Type.Array(FunctionNameSchema, { maxItems: 256 }),
    widgets: Type.Array(WidgetDeclSchema, { maxItems: 16 }),
  },
  { additionalProperties: false },
);
export type RuntimeRegistry = Static<typeof RuntimeRegistrySchema>;

/**
 * A push the service sends without being asked: the plugin's settings changed (the whole new
 * values, secrets excluded), the app language changed, or a plugin surface sent the runtime a
 * message. Module events arrive on the runtime's own `subscribe` requests instead.
 */
export const RuntimeEventSchema = Type.Union([
  Message({
    kind: Type.Literal('settings'),
    values: Type.Record(Type.String({ maxLength: 128 }), Type.Unknown(), { maxProperties: 256 }),
  }),
  Message({
    kind: Type.Literal('language'),
    language: Type.String({ minLength: 2, maxLength: 35 }),
  }),
  Message({ kind: Type.Literal('surface'), surface: ItemNameSchema, data: Type.Unknown() }),
]);
export type RuntimeEvent = Static<typeof RuntimeEventSchema>;

/**
 * Why the service stops a runtime; the runtime's `onStop` receives it. `idle`: no consumer is left
 * after the grace period; `revision`: a newer revision replaced it; `disabled`, `removed`: the
 * plugin was turned off or uninstalled; `trust`: its trusted code changed or trust was withdrawn;
 * `limits`: it exceeded its memory or CPU limit; `restart`: the user restarted it; `user`: the user
 * stopped it (it starts again on its next use); `service`: the service is stopping.
 */
export const RuntimeShutdownReasonSchema = Type.Union([
  Type.Literal('idle'),
  Type.Literal('revision'),
  Type.Literal('disabled'),
  Type.Literal('removed'),
  Type.Literal('trust'),
  Type.Literal('limits'),
  Type.Literal('restart'),
  Type.Literal('user'),
  Type.Literal('service'),
]);
export type RuntimeShutdownReason = Static<typeof RuntimeShutdownReasonSchema>;

/** The end of a capability request: its answer (the op's output schema) or its failure. */
const CapResult = [
  Message({
    t: Type.Literal('capResult'),
    id: IpcIdSchema,
    ok: Type.Literal(true),
    value: Type.Unknown(),
  }),
  Message({
    t: Type.Literal('capResult'),
    id: IpcIdSchema,
    ok: Type.Literal(false),
    error: CapabilityErrorSchema,
  }),
] as const;

/**
 * The service's answers to one `capCall` or `subscribe`: chunks of a streaming op, or the events
 * of a subscription, then one `capResult` (a subscription's ends it).
 */
export const RuntimeCapReplySchema = Type.Union([
  Message({ t: Type.Literal('capChunk'), id: IpcIdSchema, data: Type.Unknown() }),
  ...CapResult,
]);
export type RuntimeCapReply = Static<typeof RuntimeCapReplySchema>;

/** Service → runtime. */
export const RuntimeParentMessageSchema = Type.Union([
  /** Runs a registered function; `stream` asks for `chunk`s before the `result`. */
  Message({
    t: Type.Literal('call'),
    id: IpcIdSchema,
    target: RuntimeCallTargetSchema,
    input: Type.Unknown(),
    stream: Type.Boolean(),
  }),
  /** Runs the hook of `event` the manifest declares in `mode`; answered by one `result`. */
  Message({
    t: Type.Literal('hook'),
    id: IpcIdSchema,
    event: HookEventSchema,
    mode: HookModeSchema,
    payload: Type.Unknown(),
  }),
  /** Renders one widget for one family; the `result`'s value is a `WidgetTimeline`. */
  Message({
    t: Type.Literal('widget'),
    id: IpcIdSchema,
    widgetId: WidgetIdSchema,
    family: WidgetFamilySchema,
    config: WidgetConfigSchema,
  }),
  Message({ t: Type.Literal('event'), event: RuntimeEventSchema }),
  /** The caller of `call`, `hook` or `widget` request `id` went away; the runtime aborts it. */
  Message({ t: Type.Literal('cancel'), id: IpcIdSchema }),
  ...RuntimeCapReplySchema.anyOf,
  /** Stop now: the runtime runs `onStop(reason)`, then exits; the service kills it after a grace. */
  Message({ t: Type.Literal('shutdown'), reason: RuntimeShutdownReasonSchema }),
]);
export type RuntimeParentMessage = Static<typeof RuntimeParentMessageSchema>;

/** Runtime → service. */
export const RuntimeChildMessageSchema = Type.Union([
  /** Loaded, started (`onStart` done) and listening. */
  Message({
    t: Type.Literal('ready'),
    protocol: Type.Literal(RUNTIME_PROTOCOL_VERSION),
    registry: RuntimeRegistrySchema,
  }),
  /** The next piece of a streaming `call`'s answer. */
  Message({ t: Type.Literal('chunk'), id: IpcIdSchema, data: Type.Unknown() }),
  /** The end of a `call`, `hook` or `widget` request. */
  Message({
    t: Type.Literal('result'),
    id: IpcIdSchema,
    ok: Type.Literal(true),
    value: Type.Unknown(),
  }),
  Message({
    t: Type.Literal('result'),
    id: IpcIdSchema,
    ok: Type.Literal(false),
    error: AppErrorSchema,
  }),
  /**
   * A capability op (`ai.generate`, `net.fetch`…). Plugin runtimes reach the capability broker as
   * `plugin-runtime` callers; app backends keep their own app grants until plan T7 (C9).
   */
  Message({
    t: Type.Literal('capCall'),
    id: IpcIdSchema,
    op: CapabilityOpIdSchema,
    input: Type.Unknown(),
  }),
  /** Subscribes to a module event; each event comes back as a `capChunk`. Plugin runtimes only. */
  Message({ t: Type.Literal('subscribe'), id: IpcIdSchema, event: CapabilityOpIdSchema }),
  /** The runtime no longer needs the answer to its `capCall` or `subscribe` request `id`. */
  Message({ t: Type.Literal('cancel'), id: IpcIdSchema }),
  /** `events.publish(channel, data)`: fanned out to the runtime's event subscribers. */
  Message({
    t: Type.Literal('publish'),
    kind: Type.Literal('event'),
    channel: AppEventChannelSchema,
    data: Type.Unknown(),
  }),
  /** A view the runtime fills changed: open copies of it ask for its data again. */
  Message({ t: Type.Literal('publish'), kind: Type.Literal('view'), view: ItemNameSchema }),
  /** `log` calls and stdout/stderr lines; warnings and errors become diagnostics. */
  Message({
    t: Type.Literal('log'),
    level: Type.Union([Type.Literal('info'), Type.Literal('warn'), Type.Literal('error')]),
    message: Type.String({ maxLength: 16000 }),
  }),
  /** `widgets.reload(id)`: render that widget's live instances again (every widget if absent). */
  Message({ t: Type.Literal('widgetReload'), widgetId: Type.Optional(WidgetIdSchema) }),
]);
export type RuntimeChildMessage = Static<typeof RuntimeChildMessageSchema>;

/** Where a plugin runtime runs (D6): sandboxed by default, trusted only after the user's trust. */
export const RuntimeTierSchema = Type.Union([Type.Literal('sandboxed'), Type.Literal('trusted')]);
export type RuntimeTier = Static<typeof RuntimeTierSchema>;

/**
 * Trust of one plugin's runtime (D6): `notEligible` for sources other than `local` and `agent`;
 * `untrusted` without a record (it runs sandboxed); `trusted` when the record's content hash is
 * the installed `runtimeContentHash`; `changed` when the code changed since the user trusted it,
 * which stops it until the user trusts it again or withdraws trust (it never falls back to the
 * sandbox on its own).
 */
export const RuntimeTrustStateSchema = Type.Union([
  Type.Literal('notEligible'),
  Type.Literal('untrusted'),
  Type.Literal('trusted'),
  Type.Literal('changed'),
]);
export type RuntimeTrustState = Static<typeof RuntimeTrustStateSchema>;

/** What the shell's trust dialog shows (`GET /v1/admin/approvals/plugin-trust/:pluginId`). */
export const PluginTrustDetailsSchema = Type.Object(
  {
    pluginId: RuntimeIdSchema,
    name: Type.String({ maxLength: 256 }),
    version: Type.Optional(Type.String({ maxLength: 256 })),
    source: Type.Union([Type.Literal('local'), Type.Literal('agent')]),
    /** A local source's directory; absent for agent sources. */
    location: Type.Optional(Type.String({ maxLength: 4096 })),
    revision: Type.String({ maxLength: 64 }),
    entry: Type.String({ maxLength: 1024 }),
    /** Echo it in the trust request; the service compares it with the installed hash. */
    runtimeContentHash: Type.String({ maxLength: 128 }),
    state: RuntimeTrustStateSchema,
  },
  { additionalProperties: false },
);
export type PluginTrustDetails = Static<typeof PluginTrustDetailsSchema>;

/** `POST /v1/admin/approvals/plugin-trust`: after the user confirmed the native dialog. */
export const PluginTrustRequestSchema = Type.Object(
  {
    pluginId: RuntimeIdSchema,
    runtimeContentHash: Type.String({ minLength: 1, maxLength: 128 }),
    via: Type.Union([Type.Literal('shell'), Type.Literal('cli')]),
  },
  { additionalProperties: false },
);
export type PluginTrustRequest = Static<typeof PluginTrustRequestSchema>;

export const RuntimeStateSchema = Type.Union([
  Type.Literal('stopped'),
  Type.Literal('starting'),
  Type.Literal('running'),
  Type.Literal('stopping'),
  /** Stopped after repeated failures (the circuit is open) until restarted or changed. */
  Type.Literal('failed'),
]);
export type RuntimeState = Static<typeof RuntimeStateSchema>;

/** One plugin's runtime as the plugin page and the menu bar's background section show it. */
export const PluginRuntimeStatusSchema = Type.Object(
  {
    pluginId: RuntimeIdSchema,
    /** The plugin's display name, for lists that show runtimes without the plugin list. */
    name: Type.String({ maxLength: 256 }),
    state: RuntimeStateSchema,
    tier: RuntimeTierSchema,
    trust: RuntimeTrustStateSchema,
    /** Asked for (`runtime.resident`) and granted: kept running while the service runs. */
    resident: Type.Boolean(),
    /** The revision of the newest process. */
    revision: Type.Optional(Type.String({ maxLength: 64 })),
    startedAt: Type.Optional(Type.String({ maxLength: 64 })),
    /** The last sample of the newest process. */
    usage: Type.Optional(
      Type.Object(
        { rssBytes: Type.Integer({ minimum: 0 }), cpuPercent: Type.Number({ minimum: 0 }) },
        { additionalProperties: false },
      ),
    ),
    /** The limits it is stopped at when it stays over them (D16): resident memory and CPU. */
    limits: Type.Object(
      {
        rssBytes: Type.Integer({ minimum: 1 }),
        cpuPercent: Type.Number({ exclusiveMinimum: 0 }),
      },
      { additionalProperties: false },
    ),
    /** Over a limit at the last sample; it is stopped if it stays over. */
    warning: Type.Optional(Type.Union([Type.Literal('memory'), Type.Literal('cpu')])),
    /** Why it last stopped against its will (crash, start failure, limits, changed trust). */
    failure: Type.Optional(
      Type.Object(
        { code: Type.String({ maxLength: 64 }), message: Type.String({ maxLength: 4000 }) },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);
export type PluginRuntimeStatus = Static<typeof PluginRuntimeStatusSchema>;

/** `GET /v1/plugin-runtimes`: every runtime that is running or failed, and the resident count. */
export const PluginRuntimeListResponseSchema = Type.Object(
  {
    runtimes: Type.Array(PluginRuntimeStatusSchema),
    /** More residents than this are running: the user is reminded of them (D16). */
    residentReminderAt: Type.Integer({ minimum: 1 }),
  },
  { additionalProperties: false },
);
export type PluginRuntimeListResponse = Static<typeof PluginRuntimeListResponseSchema>;
