import {
  CapabilityDeclarationSchema,
  ComponentKindSchema,
  ExecutableSchema,
  HookDeclarationSchema,
  RuntimeActivationSchema,
} from '@atd/plugin-kit/model';
import { Type, type Static } from 'typebox';
import { PluginDevelopmentSchema, PluginIdSchema } from './plugins.js';
import { PluginRuntimeStatusSchema } from './plugin-runtime.js';

/**
 * Plugin development from outside Atd: the reports of `atd plugin check|build|push` (the CLI's
 * `--json` output) and the developer routes the CLI calls on a running service. Every route is
 * shell-exposed and reachable with the plugin development token (`auth/plugin-dev-token`) as
 * well as the main token; none installs, enables, reviews, grants or trusts anything.
 *
 * - `POST /v1/admin/plugin-dev/check`       PluginDevProjectRequest → PluginDevReport
 * - `POST /v1/admin/plugin-dev/build`       PluginDevProjectRequest → PluginDevReport
 * - `POST /v1/admin/plugin-dev/push`        PluginDevProjectRequest → PluginDevPushAnswer
 * - `GET  /v1/admin/plugin-dev/:id/status`  → PluginDevStatus
 * - `GET  /v1/admin/plugin-dev/:id/logs?after=<seq>` → PluginDevLogs
 * - `POST /v1/admin/plugin-dev/:id/reload`  → PluginRuntimeStatus
 * - `GET  /v1/admin/plugin-dev/slots?slot=` and `/capabilities?module=` → the `plugin` tool's answers
 *
 * A project is the folder `atd plugin init` lays out: the source in `plugin/`, the CLI's state in
 * `.atd/` (the type snapshot `sdk/`, the assembled bundle `build/`, `project.json`). Builds write
 * only `.atd/build.next` and `.atd/build`.
 */

/** The response header every developer route carries: the service's `ATD_HOST_API_VERSION`. */
export const PLUGIN_DEV_HOST_API_HEADER = 'x-atd-host-api-version';

/** `check`, `build` and `push`: the project folder, absolute. */
export const PluginDevProjectRequestSchema = Type.Object(
  { project: Type.String({ minLength: 1, maxLength: 4096 }) },
  { additionalProperties: false },
);
export type PluginDevProjectRequest = Static<typeof PluginDevProjectRequestSchema>;

/**
 * What installing the bundle would ask the user to review, as the installer computes its scope:
 * the kinds it contributes, the capabilities with their purposes, the `net.fetch` hosts, the hooks
 * and their modes, the runtime and every executable entry point.
 */
export const PluginDevReviewSchema = Type.Object(
  {
    kinds: Type.Array(ComponentKindSchema),
    capabilities: Type.Array(CapabilityDeclarationSchema),
    netHosts: Type.Array(Type.String()),
    /** `net.fetch` declares `*`: any internet host. */
    anyHost: Type.Boolean(),
    hooks: Type.Array(HookDeclarationSchema),
    runtime: Type.Optional(
      Type.Object(
        {
          entry: Type.String({ maxLength: 512 }),
          activation: Type.Array(RuntimeActivationSchema),
          resident: Type.Boolean(),
        },
        { additionalProperties: false },
      ),
    ),
    executables: Type.Array(ExecutableSchema),
  },
  { additionalProperties: false },
);
export type PluginDevReview = Static<typeof PluginDevReviewSchema>;

/** The type check of the code; it never refuses a build, as in Atd. */
export const PluginDevTypecheckSchema = Type.Object(
  {
    ok: Type.Boolean(),
    errorCount: Type.Integer({ minimum: 0 }),
    /** `file:line:column TSxxxx message`, at most 50. */
    errors: Type.Array(Type.String({ maxLength: 4000 }), { maxItems: 50 }),
    /** Why `tsc` gave no verdict (a timeout, a crash). */
    failure: Type.Optional(Type.String({ maxLength: 4000 })),
  },
  { additionalProperties: false },
);
export type PluginDevTypecheck = Static<typeof PluginDevTypecheckSchema>;

const Lines = Type.Array(Type.String({ maxLength: 4000 }), { maxItems: 200 });

/**
 * The answer of `check` and `build`. `ok` is false when the source is refused (staging), the
 * build fails or the bundle disagrees with its manifest; those reasons are `errors`. Type errors
 * and manifest diagnostics never make it false. `ran` says where the pipeline ran: in the running
 * service, or in the CLI while Atd was not running.
 */
export const PluginDevReportSchema = Type.Object(
  {
    ok: Type.Boolean(),
    ran: Type.Union([Type.Literal('service'), Type.Literal('local')]),
    project: Type.String({ maxLength: 4096 }),
    /** The manifest's `name`, once `plugin.json` reads as one. */
    pluginId: Type.Optional(Type.String({ maxLength: 128 })),
    version: Type.Optional(Type.String({ maxLength: 128 })),
    errors: Lines,
    /** The end of the builder's output when the build failed. */
    log: Type.Optional(Type.String({ maxLength: 16000 })),
    typecheck: Type.Optional(PluginDevTypecheckSchema),
    /** plugin-kit's diagnostics of the bundle: skipped components, unreadable files. */
    diagnostics: Lines,
    /** Built surfaces no surface uses, a type snapshot from another Atd build, and the like. */
    notes: Lines,
    review: Type.Optional(PluginDevReviewSchema),
    /** `build`: the assembled bundle, `<project>/.atd/build`, which Atd installs from. */
    output: Type.Optional(Type.String({ maxLength: 4096 })),
  },
  { additionalProperties: false },
);
export type PluginDevReport = Static<typeof PluginDevReportSchema>;

const Failure = Type.Object(
  {
    message: Type.String({ maxLength: 4000 }),
    at: Type.String({ maxLength: 64 }),
    keptRevision: Type.String({ maxLength: 64 }),
  },
  { additionalProperties: false },
);

/**
 * What a push of a built project came to:
 * - `review-requested`: no plugin is installed from this folder; Atd opened the install review
 *   (`shown` is whether it could) and the user installs and turns it on there;
 * - `installed-disabled`: installed from this folder and off, and the push brought no new
 *   revision: the user has not turned it on;
 * - `updated`: the new revision is installed (or the folder's revision already ran and is on);
 *   `enabled` keeps the user's choice;
 * - `needs-review`: the new revision asks for more than the user reviewed; Atd opened the
 *   plugin's page, and only the reviewed scope runs until the user accepts;
 * - `reinstall-failed`: the running revision stays (`failure.keptRevision`).
 */
export const PluginDevPushResultSchema = Type.Union([
  Type.Object(
    {
      state: Type.Literal('review-requested'),
      pluginId: PluginIdSchema,
      previewId: Type.String({ maxLength: 64 }),
      shown: Type.Boolean(),
      build: PluginDevReportSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      state: Type.Literal('installed-disabled'),
      pluginId: PluginIdSchema,
      revision: Type.String({ maxLength: 64 }),
      enabled: Type.Literal(false),
      build: PluginDevReportSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      state: Type.Literal('updated'),
      pluginId: PluginIdSchema,
      revision: Type.String({ maxLength: 64 }),
      enabled: Type.Boolean(),
      build: PluginDevReportSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      state: Type.Literal('needs-review'),
      pluginId: PluginIdSchema,
      revision: Type.String({ maxLength: 64 }),
      enabled: Type.Boolean(),
      shown: Type.Boolean(),
      build: PluginDevReportSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      state: Type.Literal('reinstall-failed'),
      pluginId: PluginIdSchema,
      failure: Failure,
      build: PluginDevReportSchema,
    },
    { additionalProperties: false },
  ),
]);
export type PluginDevPushResult = Static<typeof PluginDevPushResultSchema>;
export type PluginDevPushState = PluginDevPushResult['state'];

/**
 * Why `push` handed nothing to the user although the build passed: a plugin of that name comes
 * from another source (`name-conflict`), or the same plugin was installed from another folder
 * (`other-folder`). `message` names the other copy; the user removes it in Settings, or the
 * plugin is renamed.
 */
export const PluginDevPushRefusalSchema = Type.Object(
  {
    reason: Type.Union([Type.Literal('name-conflict'), Type.Literal('other-folder')]),
    pluginId: PluginIdSchema,
    message: Type.String({ maxLength: 4000 }),
    build: PluginDevReportSchema,
  },
  { additionalProperties: false },
);
export type PluginDevPushRefusal = Static<typeof PluginDevPushRefusalSchema>;

/**
 * `push` answers a result (`state`), a refusal (`reason`), or the build report alone
 * (`ok: false`) when the build published nothing.
 */
export const PluginDevPushAnswerSchema = Type.Union([
  PluginDevPushResultSchema,
  PluginDevPushRefusalSchema,
  PluginDevReportSchema,
]);
export type PluginDevPushAnswer = Static<typeof PluginDevPushAnswerSchema>;

/**
 * `status`: a plugin installed from a local folder, as `plugin diagnostics` describes it, with
 * the last failed reinstall. `runtimeLog` holds the newest lines of its runtime log. A plugin
 * that is not installed (yet) answers `installed: false`, `state: 'not-installed'`.
 */
const InstalledStatus = Type.Object(
  {
    pluginId: PluginIdSchema,
    installed: Type.Literal(true),
    state: Type.Literal('installed'),
    revision: Type.String({ maxLength: 64 }),
    enabled: Type.Boolean(),
    review: Type.Union([Type.Literal('reviewed'), Type.Literal('needs-review')]),
    development: PluginDevelopmentSchema,
    runtime: Type.Optional(PluginRuntimeStatusSchema),
    runtimeLog: Type.Array(Type.String({ maxLength: 4000 }), { maxItems: 200 }),
    diagnostics: Lines,
  },
  { additionalProperties: false },
);
export const PluginDevStatusSchema = Type.Union([
  InstalledStatus,
  Type.Object(
    {
      pluginId: PluginIdSchema,
      installed: Type.Literal(false),
      state: Type.Literal('not-installed'),
    },
    { additionalProperties: false },
  ),
]);
export type PluginDevStatus = Static<typeof PluginDevStatusSchema>;

/** One line of a plugin's runtime log; `seq` grows by one per line the service keeps. */
export const PluginDevLogLineSchema = Type.Object(
  {
    seq: Type.Integer({ minimum: 1 }),
    at: Type.String({ maxLength: 64 }),
    revision: Type.String({ maxLength: 64 }),
    level: Type.Union([Type.Literal('info'), Type.Literal('warn'), Type.Literal('error')]),
    message: Type.String({ maxLength: 2000 }),
  },
  { additionalProperties: false },
);
export type PluginDevLogLine = Static<typeof PluginDevLogLineSchema>;

/**
 * `logs`: the kept lines after `after` (all kept lines without it), oldest first; `next` is the
 * cursor to pass next time. Lines that dropped out of the ring before they were read are gone.
 */
export const PluginDevLogsSchema = Type.Object(
  {
    lines: Type.Array(PluginDevLogLineSchema, { maxItems: 200 }),
    next: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);
export type PluginDevLogs = Static<typeof PluginDevLogsSchema>;

export const PluginDevLogsQuerySchema = Type.Object(
  { after: Type.Optional(Type.String({ pattern: '^(0|[1-9][0-9]{0,15})$' })) },
  { additionalProperties: false },
);

export const PluginDevSlotsQuerySchema = Type.Object(
  { slot: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })) },
  { additionalProperties: false },
);

export const PluginDevCapabilitiesQuerySchema = Type.Object(
  { module: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })) },
  { additionalProperties: false },
);
