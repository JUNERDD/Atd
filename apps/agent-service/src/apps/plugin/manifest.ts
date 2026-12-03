import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Type, type Static } from 'typebox';
import {
  APP_CAPABILITY_MODULES,
  APP_CAPABILITY_OPS,
  APP_DESCRIPTION_MAX_LENGTH,
  AppIdSchema,
  AppRuntimeWindowSchema,
  AppSurfaceSchema,
  CAPABILITY_ANY_HOST,
  CAPABILITY_MODULES,
  parse,
  type AppId,
  type AppManifest,
  type AppRuntimeWindow,
  type AppSurface,
  type Capability,
} from '@atd/agent-contracts';
import {
  AGENT_PLUGINS_SCHEMA,
  ATD_NAMESPACE,
  CapabilityDeclarationSchema,
  LOCALE_REFERENCE_PATTERN,
  NET_FETCH_OP,
  type CapabilityDeclaration,
} from '@atd/plugin-kit';
import { runtimeWindow } from '../records.js';

/**
 * The `plugin.json` an app's revision carries (C38 §2–§6, C39): an Agent Plugins manifest whose
 * `best.atd` extension declares the backend, the app window and what the backend may reach. Every
 * app build and the migration generate it here, so both review the same way.
 */

/** The backend entry a build with `server/` runs. */
export const APP_SERVER_ENTRY = 'server/index.mjs';
/** The window surface: the legacy app window, declared so the plugin model knows its size. */
export const APP_WINDOW_SURFACE = 'main';
export const APP_WINDOW_DOCUMENT = 'web/index.html';
export const APP_PLUGIN_MANIFEST = 'plugin.json';

const closed = { additionalProperties: false } as const;

const WindowSurfaceSchema = Type.Object(
  {
    name: Type.Literal(APP_WINDOW_SURFACE),
    kind: Type.Literal('window'),
    document: Type.Literal(APP_WINDOW_DOCUMENT),
    window: AppRuntimeWindowSchema,
    material: AppSurfaceSchema,
  },
  closed,
);

/** What `appPluginManifest` writes; reading a revision's `plugin.json` checks it against this. */
export const AppPluginManifestSchema = Type.Object(
  {
    $schema: Type.Literal(AGENT_PLUGINS_SCHEMA),
    name: AppIdSchema,
    version: Type.String({ pattern: '^[1-9][0-9]*\\.0\\.0$' }),
    description: Type.Optional(
      Type.String({ minLength: 1, maxLength: APP_DESCRIPTION_MAX_LENGTH }),
    ),
    extensions: Type.Object(
      {
        [ATD_NAMESPACE]: Type.Object(
          {
            runtime: Type.Optional(Type.Object({ entry: Type.Literal(APP_SERVER_ENTRY) }, closed)),
            permissions: Type.Object(
              { capabilities: Type.Array(CapabilityDeclarationSchema, { maxItems: 64 }) },
              closed,
            ),
            contributes: Type.Object({ surfaces: Type.Tuple([WindowSurfaceSchema]) }, closed),
          },
          closed,
        ),
      },
      closed,
    ),
  },
  closed,
);
export type AppPluginManifest = Static<typeof AppPluginManifestSchema>;

/** The hosts an app's backend may reach through `net.fetch`; none declares no `net.fetch`. */
export interface AppPluginNetwork {
  hosts: readonly string[];
}

/** A migrated app keeps any internet host under its revocable migration grant (C6, C38 §6). */
export const MIGRATED_APP_NETWORK: AppPluginNetwork = { hosts: [CAPABILITY_ANY_HOST] };

/** A build declares exactly its manifest's named hosts (`network.hosts`, C39 U9). */
export function buildNetwork(manifest: AppManifest): AppPluginNetwork {
  return { hosts: manifest.network?.hosts ?? [] };
}

/**
 * The plugin version of app version `n`: `<n>.0.0`. A revision is built (or migrated) as one app
 * version and keeps its manifest's version when a revert republishes its files unchanged, so the
 * app's current version is the overlay's `currentVersion`, never this string.
 */
export function appPluginVersion(n: number): string {
  return `${n}.0.0`;
}

/**
 * The consent text of a category the manifest gives no purpose for. English, like the purposes
 * the agent writes; a purpose shaped like a `%key%` locale reference would be looked up in locale
 * tables the revision does not have, so it is replaced by this text too.
 */
const DEFAULT_PURPOSES: Record<Capability, string> = {
  ai: 'Uses your AI models.',
  agent: 'Runs tasks with the agent.',
  memory: 'Searches and reads your memory.',
  mcp: 'Uses tools of your MCP servers.',
  web: 'Searches and reads the web.',
};

const NET_PURPOSES = {
  any: 'Reaches any internet host, as the app did before it became a plugin.',
  named: 'Fetches data from the hosts the app names.',
} as const;

const LOCALE_REFERENCE = new RegExp(LOCALE_REFERENCE_PATTERN);

function purposeOf(manifest: Pick<AppManifest, 'purposes'>, capability: Capability): string {
  const text = manifest.purposes?.[capability];
  return text && !LOCALE_REFERENCE.test(text) ? text : DEFAULT_PURPOSES[capability];
}

/**
 * The ops a category's grant covers: those of its registry module (`APP_CAPABILITY_MODULES`) that
 * apps reach (`APP_CAPABILITY_OPS`). A module's other ops (a plugin's own task ops, a surface's
 * gesture) were never part of an app's grant, so a migrated grant never widens.
 */
function categoryOps(capability: Capability): string[] {
  const module = CAPABILITY_MODULES[APP_CAPABILITY_MODULES[capability]];
  return Object.keys(module.ops).filter((op) => Object.hasOwn(APP_CAPABILITY_OPS, op));
}

/**
 * What an app may use as plugin declarations: every op of each listed category with the
 * manifest's purpose, and `net.fetch` for the network's hosts, sorted by op. A legacy app's record
 * keeps its current manifest's categories and purposes, so it yields the same declarations the
 * app's plugin will have (apps/legacy-permissions.ts).
 */
export function appCapabilityDeclarations(
  manifest: Pick<AppManifest, 'capabilities' | 'purposes'>,
  network: AppPluginNetwork,
): CapabilityDeclaration[] {
  const declared: CapabilityDeclaration[] = manifest.capabilities.flatMap((capability) =>
    categoryOps(capability).map((op) => ({ op, purpose: purposeOf(manifest, capability) })),
  );
  const hosts = [...new Set(network.hosts)].sort();
  if (hosts.length)
    declared.push({
      op: NET_FETCH_OP,
      hosts,
      purpose: hosts.includes(CAPABILITY_ANY_HOST) ? NET_PURPOSES.any : NET_PURPOSES.named,
    });
  return declared.sort((a, b) => (a.op < b.op ? -1 : a.op > b.op ? 1 : 0));
}

export interface AppPluginManifestInput {
  appId: AppId;
  /** The app version the revision is published as (`appPluginVersion`). */
  version: number;
  /** The build's validated `atd-app.json`. */
  manifest: AppManifest;
  /** Whether the build has a backend (`server/`). */
  hasServer: boolean;
  /** `buildNetwork(manifest)` for a build, `MIGRATED_APP_NETWORK` for the migration. */
  network: AppPluginNetwork;
}

/**
 * The generated `plugin.json`: name = app id, the app's description, the backend entry when the
 * build has one, the window surface with the resolved size (`runtimeWindow`, explicit minimums
 * included) and material (`opaque` unless the manifest asks for glass), every op of each listed
 * category with the manifest's purpose, and `net.fetch` for the network's hosts. Capabilities are
 * sorted, so the same build always yields the same file and revision.
 */
export function appPluginManifest(input: AppPluginManifestInput): AppPluginManifest {
  const { appId, manifest, hasServer, network } = input;
  return parse(AppPluginManifestSchema, {
    $schema: AGENT_PLUGINS_SCHEMA,
    name: appId,
    version: appPluginVersion(input.version),
    ...(manifest.description ? { description: manifest.description } : {}),
    extensions: {
      [ATD_NAMESPACE]: {
        ...(hasServer ? { runtime: { entry: APP_SERVER_ENTRY } } : {}),
        permissions: { capabilities: appCapabilityDeclarations(manifest, network) },
        contributes: {
          surfaces: [
            {
              name: APP_WINDOW_SURFACE,
              kind: 'window',
              document: APP_WINDOW_DOCUMENT,
              window: runtimeWindow(manifest),
              material: manifest.window.surface ?? 'opaque',
            },
          ],
        },
      },
    },
  });
}

/** A revision's generated `plugin.json`; throws when it is missing or not one this module wrote. */
export async function readAppPluginManifest(revisionDir: string): Promise<AppPluginManifest> {
  const text = await readFile(path.join(revisionDir, APP_PLUGIN_MANIFEST), 'utf8');
  return parse(AppPluginManifestSchema, JSON.parse(text));
}

/** The window a revision declares: its resolved size and material (`/v1/apps/:id/runtime`). */
export function appWindowOf(manifest: AppPluginManifest): {
  window: AppRuntimeWindow;
  surface: AppSurface;
} {
  const [surface] = manifest.extensions[ATD_NAMESPACE].contributes.surfaces;
  return { window: surface.window, surface: surface.material };
}
