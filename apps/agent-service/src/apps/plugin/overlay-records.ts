import path from 'node:path';
import { Type, type Static } from 'typebox';
import {
  AppAccentColorSchema,
  AppIdSchema,
  AppManifestSchema,
  AppNameSchema,
  AppTypecheckSchema,
  APP_DESCRIPTION_MAX_LENGTH,
  APP_MAX_VERSIONS,
  APP_SUMMARY_MAX_LENGTH,
  Identifier,
  WidgetDeclSchema,
} from '@atd/agent-contracts';
import { PublishedRevisionSchema } from '@atd/plugin-kit';
import { pluginHostPath } from '../../plugins/host.js';

/**
 * The app overlay (C38 §3): what an app that became a plugin keeps beyond its plugin record. The
 * plugin store holds the code and its revisions; the overlay holds the app's name, versions and
 * widgets, which the plugin model has no room for. The data store id lives in `PluginDataStores`
 * and grants in capability consents, never here. The service alone writes these files.
 */

const closed = { additionalProperties: false } as const;
const VersionNumber = Type.Integer({ minimum: 1 });
/** An app build revision: one more for every publish (`AppSummary.revision`). */
const BuildRevision = Type.Integer({ minimum: 1 });

/**
 * One kept version. `revision` is the plugin revision (content hash) holding its files; `build`
 * is the app's build revision of those files (`AppVersion.revision`), which an in-place build
 * changes under the same `n`. `createdAt` is when the version was first published; the rest
 * describes the build that last wrote it. A revert has no `runId`.
 */
export const AppOverlayVersionSchema = Type.Object(
  {
    n: VersionNumber,
    revision: PublishedRevisionSchema.properties.revision,
    build: BuildRevision,
    createdAt: Type.String(),
    updatedAt: Type.String(),
    runId: Type.Optional(Identifier),
    summary: Type.Optional(Type.String({ maxLength: APP_SUMMARY_MAX_LENGTH })),
    typecheck: Type.Optional(AppTypecheckSchema),
  },
  closed,
);
export type AppOverlayVersion = Static<typeof AppOverlayVersionSchema>;

/**
 * `<appId>/app.json`. `sourceTaskId` is the task whose builds publish to the app (the edit
 * binding). `versions` are newest first, at most `APP_MAX_VERSIONS`, and always include
 * `currentVersion`. `revision` is the build revision of the current version's files: every
 * publish (in place, new version or revert) takes the next one, while a rename or a widget report
 * leaves it, since open windows, widget renders and icon caches key on it. `widgets` are the
 * declarations the backend of build `widgetsRevision` last reported (null before any report), as
 * the legacy record keeps them (apps/records.ts).
 */
export const AppOverlaySchema = Type.Object(
  {
    id: AppIdSchema,
    name: AppNameSchema,
    description: Type.String({ maxLength: APP_DESCRIPTION_MAX_LENGTH }),
    accentColor: Type.Optional(AppAccentColorSchema),
    sourceTaskId: Identifier,
    currentVersion: VersionNumber,
    versions: Type.Array(AppOverlayVersionSchema, { minItems: 1, maxItems: APP_MAX_VERSIONS }),
    purposes: AppManifestSchema.properties.purposes,
    widgets: Type.Array(WidgetDeclSchema, { maxItems: 16 }),
    widgetsRevision: Type.Union([BuildRevision, Type.Null()]),
    revision: BuildRevision,
    createdAt: Type.String(),
    updatedAt: Type.String(),
  },
  closed,
);
export type AppOverlay = Static<typeof AppOverlaySchema>;

/** `index.json`: the list revision and a summary line per app, for humans and recovery. */
export const AppOverlayIndexSchema = Type.Object(
  {
    version: Type.Literal(1),
    revision: Type.Integer({ minimum: 0 }),
    apps: Type.Array(
      Type.Object(
        {
          id: AppIdSchema,
          name: AppNameSchema,
          currentVersion: VersionNumber,
          updatedAt: Type.String(),
        },
        closed,
      ),
    ),
  },
  closed,
);

/**
 * Where the overlay lives, beside the plugin host's other files (the installer owns
 * `<dataDir>/plugins` alone):
 *
 * ```
 * plugin-host/apps/
 *   index.json             the list revision and app summaries (AppOverlayStore)
 *   <appId>/
 *     app.json             the overlay record
 *     diagnostics.jsonl    the diagnostics ring
 *     widgets/             the latest widget snapshots
 * ```
 *
 * Build scratch, sandbox profiles and the dependency cache stay under `<dataDir>/apps/`, and the
 * app's data directory is the plugin's (`<dataDir>/plugins/data/<appId>/`).
 */
export class AppOverlayPaths {
  readonly root: string;

  constructor(readonly dataDir: string) {
    this.root = pluginHostPath(dataDir, 'apps');
  }

  get indexFile(): string {
    return path.join(this.root, 'index.json');
  }

  app(appId: string): string {
    return path.join(this.root, appId);
  }

  appFile(appId: string): string {
    return path.join(this.app(appId), 'app.json');
  }

  diagnostics(appId: string): string {
    return path.join(this.app(appId), 'diagnostics.jsonl');
  }

  widgets(appId: string): string {
    return path.join(this.app(appId), 'widgets');
  }
}
