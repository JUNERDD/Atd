import { Type, type Static } from 'typebox';
import type { CapabilityModuleId } from './capabilities.js';

/**
 * Identity and capability vocabulary of user apps (the "Create App" feature), shared by the app
 * records (`apps.ts`), app capability ops (`app-capability-ops.ts`), widgets (`widgets.ts`) and
 * task origins.
 * Kept free of other contract value imports so each of those can depend on it without a cycle.
 */

/** `app-` and ten lowercase alphanumerics: also a valid host of the app's `ai-userapp://` URL. */
export const APP_ID_PATTERN = '^app-[a-z0-9]{10}$';
/** A user app id; the service generates it when the first build publishes the app. */
export const AppIdSchema = Type.String({ pattern: APP_ID_PATTERN });
export type AppId = Static<typeof AppIdSchema>;

/**
 * The identity of one runtime child process (plugin runtime or app backend, plan T3.1): an
 * installed plugin's id, which is its manifest name (plugin-kit `PLUGIN_NAME_PATTERN`, never with
 * `--` or `..`), or a legacy app id, which the same pattern accepts. The child reads it from
 * `ATD_RUNTIME_ID` (`plugin-runtime.ts`); the shell checks the same pattern.
 */
export const RUNTIME_ID_PATTERN = '^(?!.*(?:--|\\.\\.))[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$';
export const RuntimeIdSchema = Type.String({
  minLength: 1,
  maxLength: 64,
  pattern: RUNTIME_ID_PATTERN,
});
export type RuntimeId = Static<typeof RuntimeIdSchema>;

const RUNTIME_ID = new RegExp(RUNTIME_ID_PATTERN);
const APP_ID = new RegExp(APP_ID_PATTERN);

export function isRuntimeId(value: string): boolean {
  return RUNTIME_ID.test(value);
}

/** Whether a runtime id is a legacy app id, whose child also gets `ATD_APP_ID`. */
export function isLegacyAppId(value: string): boolean {
  return APP_ID.test(value);
}

export const APP_NAME_MAX_LENGTH = 64;
export const APP_DESCRIPTION_MAX_LENGTH = 500;
/** An app's display name, from its manifest or a rename. */
export const AppNameSchema = Type.String({ minLength: 1, maxLength: APP_NAME_MAX_LENGTH });

/**
 * The per-app `WKWebsiteDataStore(forIdentifier:)` id: an uppercase canonical UUID the service
 * generates once per app and never changes, so the app's web storage survives new versions.
 */
export const DataStoreIdSchema = Type.String({
  pattern: '^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$',
});
export type DataStoreId = Static<typeof DataStoreIdSchema>;

/**
 * An app's accent color as `#RRGGBB`: its identity color, as an asset catalog's AccentColor is for
 * a native app. The page's primary controls and focus rings, the app's widgets and Atd's own views
 * of the app take it, each adapting the one value to light and dark appearance.
 */
export const AppAccentColorSchema = Type.String({ pattern: '^#[0-9A-Fa-f]{6}$' });
export type AppAccentColor = Static<typeof AppAccentColorSchema>;

/**
 * Service capabilities an app backend reaches through the parent's capability proxy, each behind
 * a per-app consent. Storage (db, kv, files) and logs need no consent and run inside the backend.
 */
export const APP_CAPABILITIES = ['ai', 'agent', 'memory', 'mcp', 'web'] as const;
export const CapabilitySchema = Type.Union([
  Type.Literal('ai'),
  Type.Literal('agent'),
  Type.Literal('memory'),
  Type.Literal('mcp'),
  Type.Literal('web'),
]);
/** Kept literal so the static type stays a union; update it together with `APP_CAPABILITIES`. */
export type Capability = Static<typeof CapabilitySchema>;

/**
 * The capability registry module (`capabilities-modules.ts`) each grant category stands for. An
 * app's grant covers the category's ops in `APP_CAPABILITY_OPS` (`<capability>.<op>`), which are
 * that module's ops too; when apps become plugins (plan T7), each `granted` or `denied` answer
 * becomes the consent of this module, scoped to those ops. Until then app grants stay in
 * `app.json` and nothing reads this map at run time.
 */
export const APP_CAPABILITY_MODULES = {
  ai: 'ai',
  agent: 'agent',
  memory: 'memory',
  mcp: 'mcp',
  web: 'web',
} as const satisfies Record<Capability, CapabilityModuleId>;

/** The user's answer to a capability consent; an absent grant means not asked yet. */
export const GrantStateSchema = Type.Union([Type.Literal('granted'), Type.Literal('denied')]);
export type GrantState = Static<typeof GrantStateSchema>;

/** One app's stored consents (`app.json` `grants`): a capability without a key was never asked. */
export const AppGrantsSchema = Type.Object(
  {
    ai: Type.Optional(GrantStateSchema),
    agent: Type.Optional(GrantStateSchema),
    memory: Type.Optional(GrantStateSchema),
    mcp: Type.Optional(GrantStateSchema),
    web: Type.Optional(GrantStateSchema),
  },
  { additionalProperties: false },
);
export type AppGrants = Static<typeof AppGrantsSchema>;

/**
 * The name of one backend API function (a key of `defineBackend({ api })`), as it appears in
 * `POST /v1/apps/:appId/api/:name` and the IPC `call`: a JavaScript identifier without `$`.
 */
export const AppApiNameSchema = Type.String({ pattern: '^[A-Za-z_][A-Za-z0-9_]{0,63}$' });
export type AppApiName = Static<typeof AppApiNameSchema>;

/**
 * A failure an app call or capability request ends with, on the NDJSON stream and over IPC.
 * `code` is a service error code (`protocol.ts`) for failures the service raises, or the code the
 * backend threw; `message` is shown to the app as is.
 */
export const AppErrorSchema = Type.Object(
  {
    code: Type.String({ minLength: 1, maxLength: 64, pattern: '^[A-Za-z0-9_.-]+$' }),
    message: Type.String({ maxLength: 4000 }),
  },
  { additionalProperties: false },
);
export type AppError = Static<typeof AppErrorSchema>;
