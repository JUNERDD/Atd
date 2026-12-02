import { Type, type Static } from 'typebox';
import { Identifier } from './identifiers.js';
import { PluginIdSchema } from './plugins.js';

/**
 * The capability layer's vocabulary (plugin-system design §3): the one registry, broker and tiered
 * authorization through which every consumer reaches system and user data. Op descriptors and the
 * registry seed live in `capabilities-descriptors.ts` and `capabilities-modules.ts`; consent and
 * pending-request records in `capabilities-consents.ts`.
 *
 * An operation id is `<module>.<op>` (cross-contract C1): the module is the first segment, and
 * nested names are allowed (`agent.tasks.create`). Event ids follow the same format.
 */

/** Every module id the registry knows (design §3); plugins name ops of these in `permissions`. */
export const CAPABILITY_MODULE_IDS = [
  'ai',
  'agent',
  'memory',
  'web',
  'net',
  'mcp',
  'files',
  'clipboard',
  'selection',
  'links',
  'notifications',
  'status',
  'ui',
  'resources',
  'computer',
] as const;
/** Kept literal so the static type stays a union; update it together with the list above. */
export const CapabilityModuleIdSchema = Type.Union([
  Type.Literal('ai'),
  Type.Literal('agent'),
  Type.Literal('memory'),
  Type.Literal('web'),
  Type.Literal('net'),
  Type.Literal('mcp'),
  Type.Literal('files'),
  Type.Literal('clipboard'),
  Type.Literal('selection'),
  Type.Literal('links'),
  Type.Literal('notifications'),
  Type.Literal('status'),
  Type.Literal('ui'),
  Type.Literal('resources'),
  Type.Literal('computer'),
]);
export type CapabilityModuleId = Static<typeof CapabilityModuleIdSchema>;

const MODULE_IDS: ReadonlySet<string> = new Set(CAPABILITY_MODULE_IDS);

export function isCapabilityModuleId(value: string): value is CapabilityModuleId {
  return MODULE_IDS.has(value);
}

/** C1: lowercase module segment, then one or more camelCase segments. */
export const CAPABILITY_OP_ID_PATTERN = '^[a-z][a-z0-9]*(\\.[a-z][a-zA-Z0-9]*)+$';
const OP_ID = new RegExp(CAPABILITY_OP_ID_PATTERN);
export const CapabilityOpIdSchema = Type.String({
  maxLength: 128,
  pattern: CAPABILITY_OP_ID_PATTERN,
});
export type CapabilityOpId = Static<typeof CapabilityOpIdSchema>;

export function isCapabilityOpId(value: string): boolean {
  return value.length <= 128 && OP_ID.test(value);
}

/** The module segment of an op or event id (`agent.tasks.create` → `agent`). */
export function capabilityModuleOf(opId: string): string {
  const dot = opId.indexOf('.');
  return dot < 0 ? opId : opId.slice(0, dot);
}

/**
 * Where a module's implementation runs: inside the service, in the macOS shell (declared over its
 * control stream while connected), or in an out-of-process server (MCP).
 */
export const CapabilityHostSchema = Type.Union([
  Type.Literal('service'),
  Type.Literal('shell'),
  Type.Literal('external'),
]);
export type CapabilityHost = Static<typeof CapabilityHostSchema>;

/**
 * How an operation is authorized, by consumer:
 * - `open`: touches no user data or system state; never asked.
 * - `grant`: one consent per plugin and module (revocable); a task goes through its gate.
 * - `gesture`: the user's own action in the host's panel or prompt is the consent.
 * - `sensitive`: continuous access to personal data or acting for the user; a plugin needs
 *   explicit consent with a visible indicator, a task confirms every call.
 * The renderer is trusted at every tier.
 */
export const CapabilityTierSchema = Type.Union([
  Type.Literal('open'),
  Type.Literal('grant'),
  Type.Literal('gesture'),
  Type.Literal('sensitive'),
]);
export type CapabilityTier = Static<typeof CapabilityTierSchema>;

/** Orders tiers by how much they ask of the user; a consent covering several ops records the highest. */
const TIER_RANK: Readonly<Record<CapabilityTier, number>> = {
  open: 0,
  gesture: 1,
  grant: 2,
  sensitive: 3,
};

export function strongestTier(tiers: readonly CapabilityTier[]): CapabilityTier {
  let strongest: CapabilityTier = 'open';
  for (const tier of tiers) if (TIER_RANK[tier] > TIER_RANK[strongest]) strongest = tier;
  return strongest;
}

/** What an op does: reads data, changes data or system state, or acts for the user elsewhere. */
export const CapabilityEffectSchema = Type.Union([
  Type.Literal('read'),
  Type.Literal('write'),
  Type.Literal('act'),
]);
export type CapabilityEffect = Static<typeof CapabilityEffectSchema>;

/**
 * An op that presents host UI attached to the caller's window: a system `panel` (open, save) or a
 * `prompt` (confirming a link). The host runs one at a time and keeps it out of screenshots.
 */
export const CapabilityUiSchema = Type.Union([Type.Literal('panel'), Type.Literal('prompt')]);
export type CapabilityUi = Static<typeof CapabilityUiSchema>;

/** C5: the kinds of caller the broker serves. */
export const CapabilityConsumerKindSchema = Type.Union([
  Type.Literal('renderer'),
  Type.Literal('task'),
  Type.Literal('plugin-runtime'),
  Type.Literal('plugin-surface'),
]);
export type CapabilityConsumerKind = Static<typeof CapabilityConsumerKindSchema>;

/** The consumer kinds a plugin calls as: its runtime process and its surfaces. */
export const CAPABILITY_PLUGIN_CONSUMER_KINDS: readonly CapabilityConsumerKind[] = [
  'plugin-runtime',
  'plugin-surface',
];

/** A plugin's runtime process; the runtime manager's spawn closure names the plugin. */
export const CapabilityPluginRuntimeSchema = Type.Object(
  { kind: Type.Literal('plugin-runtime'), pluginId: PluginIdSchema },
  { additionalProperties: false },
);

/** A plugin surface: an embedded iframe (renderer-attested) or a window (shell registry). */
export const CapabilityPluginSurfaceSchema = Type.Object(
  {
    kind: Type.Literal('plugin-surface'),
    pluginId: PluginIdSchema,
    surfaceId: Type.String({ minLength: 1, maxLength: 128 }),
  },
  { additionalProperties: false },
);

export const CapabilityPluginConsumerSchema = Type.Union([
  CapabilityPluginRuntimeSchema,
  CapabilityPluginSurfaceSchema,
]);
export type CapabilityPluginConsumer = Static<typeof CapabilityPluginConsumerSchema>;

/**
 * Who called, as audit lines and pending requests record it. The identity always comes from the
 * boundary that received the call (spawn closure, run binding, iframe element or shell surface
 * registry), never from the request body.
 */
export const CapabilityConsumerSchema = Type.Union([
  Type.Object({ kind: Type.Literal('renderer') }, { additionalProperties: false }),
  Type.Object(
    { kind: Type.Literal('task'), taskId: Identifier, runId: Identifier },
    { additionalProperties: false },
  ),
  CapabilityPluginRuntimeSchema,
  CapabilityPluginSurfaceSchema,
]);
export type CapabilityConsumer = Static<typeof CapabilityConsumerSchema>;

/**
 * The broker's own failure codes. An op's host may end a call with its own code too (`not_found`,
 * `auth_required`, `upstream_failed`…); input that fails its schema is `bad_request`, and an
 * answer that fails its schema is `internal`.
 * - `capability_unavailable`: unknown op, not offered in this build, or its host is not running.
 * - `capability_denied`: the consumer may not use it, the plugin does not declare it, or the
 *   user denied or could not be asked.
 * - `capability_gone`: consent revoked or the plugin disabled or removed while the call ran.
 * - `payload_too_large`: input, answer, chunk or event over the op's limits.
 * - `cancelled`: the caller went away.
 * - `timeout`: the host did not answer within the op's limit.
 */
export const CapabilityErrorCodeSchema = Type.Union([
  Type.Literal('capability_unavailable'),
  Type.Literal('capability_denied'),
  Type.Literal('capability_gone'),
  Type.Literal('payload_too_large'),
  Type.Literal('cancelled'),
  Type.Literal('timeout'),
]);
export type CapabilityErrorCode = Static<typeof CapabilityErrorCodeSchema>;

/**
 * What the user can do about a failure: open Atd so its shell hosts the module again, review a
 * plugin whose permissions changed, answer the consent request waiting in Atd, or approve the MCP
 * server the call needs.
 */
export const CapabilityRemedySchema = Type.Union([
  Type.Literal('open-atd'),
  Type.Literal('review-plugin'),
  Type.Literal('grant-access'),
  Type.Literal('approve-server'),
]);
export type CapabilityRemedy = Static<typeof CapabilityRemedySchema>;

/** A failed call as its consumer receives it; `message` is shown to the caller as is. */
export const CapabilityErrorSchema = Type.Object(
  {
    code: Type.String({ minLength: 1, maxLength: 64, pattern: '^[A-Za-z0-9_.-]+$' }),
    message: Type.String({ maxLength: 4000 }),
    remedy: Type.Optional(CapabilityRemedySchema),
  },
  { additionalProperties: false },
);
export type CapabilityError = Static<typeof CapabilityErrorSchema>;

/**
 * C6: the host pattern that stands for any internet host. It is never implied: a plugin declares
 * it and the user reviews it like any other host, and reviews show it prominently.
 */
export const CAPABILITY_ANY_HOST = '*';

/** A lowercase hostname, optionally with a leading `*.` wildcard; no scheme, port or path. */
const NAMED_HOST =
  '(?:\\*\\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*';

/** C2 host pattern of a `net.fetch` declaration: a named host, or `CAPABILITY_ANY_HOST` alone (C6). */
export const CAPABILITY_HOST_PATTERN = `^(?:\\*|${NAMED_HOST})$`;

/** A host pattern that names hosts, without `CAPABILITY_ANY_HOST` (an app's declared hosts, U9). */
export const CAPABILITY_NAMED_HOST_PATTERN = `^${NAMED_HOST}$`;
export const CapabilityHostPatternSchema = Type.String({
  maxLength: 255,
  pattern: CAPABILITY_HOST_PATTERN,
});

/**
 * Whether `host` (a URL's hostname) matches one of the declared patterns. `*.example.com` covers
 * every subdomain of `example.com` but not `example.com` itself, as a certificate wildcard does;
 * `*` covers every host. Comparison ignores case and a trailing root dot.
 */
export function matchesCapabilityHost(host: string, patterns: readonly string[]): boolean {
  const name = host.toLowerCase().replace(/\.$/, '');
  if (!name) return false;
  return patterns.some((pattern) => {
    const wanted = pattern.toLowerCase();
    if (wanted === CAPABILITY_ANY_HOST) return true;
    if (!wanted.startsWith('*.')) return name === wanted;
    const suffix = wanted.slice(1);
    return name.length > suffix.length && name.endsWith(suffix);
  });
}
