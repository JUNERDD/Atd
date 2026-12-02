import type { DatabaseSync } from 'node:sqlite';
import type { ResourceRef } from '@atd/agent-contracts';
import type { RuntimeEvent, RuntimeShutdownReason } from '../../contracts.ts';
import type { AppFiles, AppLog, KeyValueStore } from '../server/types.ts';
import type { PluginCapabilities, PluginCapabilityFacades } from './capabilities.ts';

/*
 * What plugin code sees. `runtime/context.mjs` implements it inside the runtime child and
 * `runtime/bootstrap.mjs` calls the handlers; plugin code only sees these types, so the runtime
 * (shipped with the service) can evolve without rebuilding plugins.
 */

/** The plugin's own storage in its data directory, the only place its runtime writes. */
export interface PluginStorage {
  /** `<dataDir>/app.db`, opened on first use. Migrate idempotently in `onStart`. */
  readonly db: DatabaseSync;
  readonly kv: KeyValueStore;
  readonly files: AppFiles;
}

/** A settings value as the plugin page stores it. */
export type PluginSettingValue = string | number | boolean;

/**
 * The plugin's settings (its `userConfig` values; sensitive ones included, read from the
 * keychain). The service pushes them once the runtime reported ready, before the first request
 * reaches a handler, and again after each change; `onStart` runs before that first push, so code
 * there reads them through `ready()`.
 */
export interface PluginSettings {
  /** The latest values; empty until the first push. */
  current(): Readonly<Record<string, unknown>>;
  get(key: string): unknown;
  /** Resolves with the values once the first push arrived. */
  ready(): Promise<Readonly<Record<string, unknown>>>;
  /** Called with the new values after each push; answers the unsubscribe. */
  onChange(listener: (values: Readonly<Record<string, unknown>>) => void): () => void;
}

/** What every plugin function gets as `atd`. */
export interface PluginAtd extends PluginCapabilityFacades {
  readonly pluginId: string;
  /** The plugin's only writable directory, shared by its revisions. */
  readonly dataDir: string;
  readonly storage: PluginStorage;
  readonly settings: PluginSettings;
  /** The app's language as the service last pushed it (pushed like settings); `en` before. */
  readonly language: string;
  /**
   * The text of `key` from the plugin's locale tables (`best.atd.locales`) in `language`, then
   * its base language (`zh` for `zh-CN`), then `en`; the key itself when none has it.
   * `{{name}}` placeholders take `params`.
   */
  t(key: string, params?: Readonly<Record<string, string | number | boolean>>): string;
  readonly log: AppLog;
  /** Pushes from the service (settings, language, surface messages); answers the unsubscribe. */
  onEvent(listener: (event: RuntimeEvent) => void): () => void;
  readonly events: {
    /** Delivers `data` to the plugin's open surfaces subscribed to `channel`. */
    publish(channel: string, data?: unknown): void;
  };
  readonly views: {
    /** Asks open copies of view `view` to load its data again. */
    refresh(view: string): void;
  };
  readonly capabilities: PluginCapabilities;
}

/** The `atd` of one request: the request's cancellation signal beside the facade. */
export interface PluginContext extends PluginAtd {
  readonly signal: AbortSignal;
}

/** What a `runtime`-handler command's function receives. */
export interface PluginCommandInput {
  /** The text typed after the command. */
  text: string;
  /** Its argument values. */
  args: Readonly<Record<string, string | number | boolean>>;
}

/** What a trigger's function receives, by the source that started it. */
export type PluginTriggerInput =
  | { on: 'hotkey' }
  | { on: 'schedule'; scheduledFor: string }
  | { on: 'event'; event: string; data: unknown }
  /** Copies of the files the user sent, which only this plugin can read (`resources.read`). */
  | { on: 'fileOpen'; files: ResourceRef[] };

/**
 * A plugin function. It returns a value, or an async iterable whose items stream to a caller that
 * asked for a stream (a generator's return value becomes the result). Inputs and results are JSON
 * plus `Uint8Array`s.
 */
export type PluginHandler<Input = never> = (input: Input, atd: PluginContext) => unknown;

/**
 * A plugin runtime's functions. Each name must be declared in the manifest (`best.atd`); the
 * service refuses a runtime that registers one it did not declare.
 */
export interface PluginDefinition {
  /** Runs before the runtime reports ready; a throw fails the start. Settings arrive after it. */
  onStart?: (atd: PluginAtd) => void | Promise<void>;
  /** Runs when the service stops the runtime (bounded by a short timeout). */
  onStop?: (atd: PluginAtd, reason: RuntimeShutdownReason) => void | Promise<void>;
  /** Agent hooks by event (`tool.before`, `prompt.compose`, …); payloads are the event's. */
  hooks?: Record<string, PluginHandler<never>>;
  /** Tools the agent calls; the input is the tool's declared input. */
  tools?: Record<string, PluginHandler<never>>;
  /** `runtime`-handler commands. */
  commands?: Record<string, PluginHandler<PluginCommandInput>>;
  /** Host views' data and their events. */
  views?: Record<string, PluginHandler<never>>;
  /** Trigger functions (hotkey, schedule, event, fileOpen). */
  triggers?: Record<string, PluginHandler<PluginTriggerInput>>;
  /** Functions the plugin's own surfaces call. */
  api?: Record<string, PluginHandler<never>>;
}
