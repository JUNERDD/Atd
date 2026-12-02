import { Type, type Static } from 'typebox';
import { PluginDiagnosticSchema, type PluginDiagnostic } from './diagnostics.js';
import type { PluginCounts, PluginItemKind } from './kinds.js';
import {
  NormalizedPluginSchema,
  PluginSourceSpecSchema,
  ResolvedSourceSchema,
  SourceTaskIdSchema,
  type PluginFormat,
  type PluginSourceSpec,
  type UserConfigValue,
} from './manifest.js';
import { Sha256Schema } from './primitives.js';
import { PluginFingerprintSchema, ReviewedScopeSchema, type PluginReviewStatus } from './review.js';

export type { PluginItemKind } from './kinds.js';

/** Schema version of `registry.json` and `state.json`; version 1 files are migrated on read. */
export const PLUGIN_STORE_VERSION = 2;

/** Revisions an agent source keeps for rollback, newest first. */
export const MAX_PUBLISHED_REVISIONS = 20;

/** One revision an agent task published. */
export const PublishedRevisionSchema = Type.Object(
  {
    revision: Type.String({ pattern: '^[0-9a-f]{16,64}$' }),
    publishedAt: Type.String({ maxLength: 64 }),
    taskId: SourceTaskIdSchema,
  },
  { additionalProperties: false },
);
export type PublishedRevision = Static<typeof PublishedRevisionSchema>;

/**
 * One installed plugin revision as the registry stores it. `id` is the manifest name, which is
 * unique per registry. `revision` is the content hash of the published directory, so equal
 * content always has the same revision.
 */
export const InstalledPluginSchema = Type.Object(
  {
    id: Type.String(),
    source: PluginSourceSpecSchema,
    resolved: ResolvedSourceSchema,
    revision: Type.String({ pattern: '^[0-9a-f]{16,64}$' }),
    plugin: NormalizedPluginSchema,
    fingerprint: PluginFingerprintSchema,
    /** `agent` sources: the published revisions, newest first, the current one included. */
    history: Type.Array(PublishedRevisionSchema, { maxItems: MAX_PUBLISHED_REVISIONS }),
    installedAt: Type.String(),
    updatedAt: Type.String(),
  },
  { additionalProperties: false },
);
export type InstalledPlugin = Static<typeof InstalledPluginSchema>;

/** Registry file (`registry.json`). `version` is the store schema version. */
export const PluginRegistryFileSchema = Type.Object(
  { version: Type.Literal(PLUGIN_STORE_VERSION), plugins: Type.Array(InstalledPluginSchema) },
  { additionalProperties: false },
);
export type PluginRegistryFile = Static<typeof PluginRegistryFileSchema>;

/**
 * The user's answer to a runtime's `resident: true` request (C12), bound to the permissions hash
 * it was given for: it applies only while the installed revision has that hash, which runtime
 * code changes leave alone (C3 v2).
 */
export const ResidentGrantSchema = Type.Object(
  { granted: Type.Boolean(), permissionsHash: Sha256Schema },
  { additionalProperties: false },
);
export type ResidentGrant = Static<typeof ResidentGrantSchema>;

/**
 * User state (`state.json`), shared by host and installed plugins and kept across updates.
 * `items` keys are `<kind>:<local item name>`. Sensitive config values are never stored here.
 */
export const PluginStateFileSchema = Type.Object(
  {
    version: Type.Literal(PLUGIN_STORE_VERSION),
    /** Plugin ids the user turned off. Installed plugins start in this list. */
    disabled: Type.Array(Type.String()),
    /** Per plugin: item keys the user turned off. */
    items: Type.Record(Type.String(), Type.Array(Type.String())),
    /** Per plugin: non-sensitive user config values. */
    config: Type.Record(
      Type.String(),
      Type.Record(Type.String(), Type.Union([Type.String(), Type.Number(), Type.Boolean()])),
    ),
    /**
     * Legacy, never written: per plugin, the stdio MCP server names approved before the service
     * took over launch approvals. The service reads it only to know that a one-time re-approval
     * notice is due; its presence approves nothing.
     */
    approved: Type.Optional(Type.Record(Type.String(), Type.Array(Type.String()))),
    /** Per installed plugin: the scope the user last reviewed. Absent means the baseline scope. */
    reviews: Type.Record(Type.String(), ReviewedScopeSchema),
    /** Per installed plugin: the resident grant (C12). Absent means not granted. */
    resident: Type.Optional(Type.Record(Type.String(), ResidentGrantSchema)),
  },
  { additionalProperties: false },
);
export type PluginStateFile = Static<typeof PluginStateFileSchema>;

/** An item a host-owned plugin exposes: the host decides membership and its own item state. */
export interface HostPluginItem {
  kind: PluginItemKind;
  name: string;
  /** The host's own per-item switch (for example a disabled skill or command). */
  enabled: boolean;
}

/**
 * A plugin the host synthesizes from its own stores (built-ins, personal items, shared folders).
 * Host plugins are never installed, updated or removed by the kit; their items stay unqualified.
 */
export interface HostPlugin {
  id: string;
  name: string;
  description: string;
  /** Whether the user may turn the whole plugin off. */
  toggleable: boolean;
  items: HostPluginItem[];
}

/**
 * Why an item is not effective, in precedence order: the plugin's engine range rejects the host,
 * the plugin is off, the item is off, the item is outside the reviewed scope, required config is
 * missing, or another plugin already holds its qualified name.
 */
export type ItemBlocker = 'engine' | 'plugin' | 'item' | 'review' | 'config' | 'collision';

/** One item after resolution: its qualified name and why it is (not) effective. */
export interface ResolvedItem {
  pluginId: string;
  kind: PluginItemKind;
  /** Item name inside its plugin. */
  localName: string;
  /** `<plugin>:<item>` for installed plugins, bare for host plugins. */
  name: string;
  /** The item's own switch. */
  itemEnabled: boolean;
  /** Plugin on, item on, and nothing below blocks it. */
  enabled: boolean;
  /** First reason the item is not effective, in precedence order. */
  blockedBy?: ItemBlocker;
  /** Installed content kinds (`CONTENT_KINDS`): the hash a run freezes. */
  contentHash?: string;
}

/** `engines.atd` against the host API version. */
export interface EngineCheck {
  required: string;
  compatible: boolean;
}

export interface ResolvedPlugin {
  id: string;
  origin: 'host' | 'installed';
  name: string;
  displayName?: string;
  description: string;
  version?: string;
  format?: PluginFormat;
  source?: PluginSourceSpec;
  revision?: string;
  license?: string;
  installedAt?: string;
  enabled: boolean;
  /** False when the plugin cannot be turned on at all (`engine-mismatch`). */
  enableable: boolean;
  toggleable: boolean;
  removable: boolean;
  updatable: boolean;
  needsConfig: boolean;
  counts: PluginCounts;
  diagnostics: PluginDiagnostic[];
  /** Installed plugins that declare `engines.atd`. */
  engine?: EngineCheck;
  /** Installed plugins only. */
  review?: PluginReviewStatus;
  /** Installed plugins that declare a runtime (`runtime.entry`), whether or not it may run. */
  runtime?: { entry: string };
  /** Installed plugins with a runtime: binds the trusted tier only, never review (C3 v2). */
  runtimeContentHash?: string;
  /**
   * Installed plugins whose runtime asks to keep running (`runtime.resident`): whether a grant
   * for the current permissions hash allows it.
   */
  resident?: { granted: boolean };
}

/**
 * Two effective contributions with the same effect where only one applies: a suggested shortcut
 * the host or an earlier plugin holds, a layout slot an earlier plugin orders or hides, or a rule
 * a stricter one on the same input overrides. `winner` is a plugin id, or `host` for a reserved
 * shortcut.
 */
export interface EffectConflict {
  effect: 'shortcut' | 'layout' | 'rule';
  pluginId: string;
  /** The losing item's qualified name; absent for plugin-level layout entries. */
  item?: string;
  /** The shortcut's effective keys, the layout id, or the rule's tool. */
  subject: string;
  winner: string;
}

export interface ResolvedCatalog {
  plugins: ResolvedPlugin[];
  items: ResolvedItem[];
  conflicts: EffectConflict[];
}

export type ConfigValues = Record<string, UserConfigValue>;
export { PluginDiagnosticSchema };
