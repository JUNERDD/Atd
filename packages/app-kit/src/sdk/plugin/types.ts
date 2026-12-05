import type { DatabaseSync } from 'node:sqlite';
import type { RuntimeEvent, RuntimeShutdownReason } from '../../contracts.ts';
import type { AppFiles, AppLog, KeyValueStore } from '../server/types.ts';
import type { PluginCapabilities, PluginCapabilityFacades, PluginOpInput } from './capabilities.ts';
import type {
  PluginCommandInput,
  PluginHandler,
  PluginHookHandlers,
  PluginToolHandler,
  PluginTriggerInput,
  PluginViewHandler,
} from './handlers.ts';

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
 * The plugin's settings: the values of its settings schema and of its `userConfig`, secret and
 * sensitive ones included, read from the keychain; a `userConfig` value wins when both name the
 * same key. The service pushes them once the runtime reported ready, before the first request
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

/**
 * How `views.open` and `surfaces.open` open their target. `context` is what the opened UI acts on
 * (a subject, a text): a view gets it in its `load` event and an `overlay` surface as `atd.context`;
 * a `window` or `panel` page gets none and asks its own runtime through `api` instead.
 */
export interface PluginOpenOptions {
  context?: NonNullable<PluginOpInput<'ui.open'>['context']>;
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
  /**
   * Pushes from the service (settings, language, and `{kind: 'surface', surface, data}` for each
   * `atd.send(data)` of one of the plugin's embedded surfaces); answers the unsubscribe.
   */
  onEvent(listener: (event: RuntimeEvent) => void): () => void;
  readonly events: {
    /**
     * Publishes `data` on `channel` (`[A-Za-z0-9_.:-]`, 1–64 characters) to the plugin's open
     * surfaces: an embedded surface follows it with `atd.subscribe(channel, …)` and gets the last
     * value then each newer one (at most 4 MiB as JSON, or it is not delivered); a `window` or
     * `panel` page receives it through `events.subscribe` of `@atd/app-kit/client`. Nothing is
     * kept for a surface that is not open.
     */
    publish(channel: string, data?: unknown): void;
  };
  readonly views: {
    /** Asks open copies of view `view` to load its data again. */
    refresh(view: string): void;
    /**
     * Opens this plugin's host view `view` over the panel. Allowed only while a command of this
     * plugin that the user started is still running, so call it from that command's function
     * before it returns; from a trigger, an event, a hook or background work it fails with
     * `capability_denied`. The view must be on. Declare `ui.open` in `permissions.capabilities`.
     */
    open(view: string, options?: PluginOpenOptions): Promise<void>;
  };
  readonly surfaces: {
    /**
     * Opens this plugin's `overlay`, `window` or `panel` surface, under the same rule as
     * `views.open` (only while a command the user started runs; `ui.open` declared). Other
     * surface types are refused: the host places them itself. Only an overlay receives
     * `options.context`.
     */
    open(surface: string, options?: PluginOpenOptions): Promise<void>;
  };
  readonly capabilities: PluginCapabilities;
}

/** The `atd` of one request: the request's cancellation signal beside the facade. */
export interface PluginContext extends PluginAtd {
  readonly signal: AbortSignal;
}

/**
 * A plugin runtime's functions. Each name must be declared in the manifest (`best.atd`); the
 * service refuses a runtime that registers one it did not declare.
 */
export interface PluginDefinition {
  /** Runs before the runtime reports ready; a throw fails the start. Settings arrive after it. */
  onStart?: (atd: PluginAtd) => void | Promise<void>;
  /** Runs when the service stops the runtime (bounded by a short timeout). */
  onStop?: (atd: PluginAtd, reason: RuntimeShutdownReason) => void | Promise<void>;
  /** Agent hooks by event (`tool.before`, `prompt.compose`, …), each with its event's payload. */
  hooks?: PluginHookHandlers;
  /** Tools the agent calls, by tool name; each answers a tool result. */
  tools?: Record<string, PluginToolHandler>;
  /** `runtime`-handler commands, by function name. */
  commands?: Record<string, PluginHandler<PluginCommandInput>>;
  /** Host views by name: each answers the events of its open copies. */
  views?: Record<string, PluginViewHandler>;
  /** Trigger functions (hotkey, schedule, event, fileOpen). */
  triggers?: Record<string, PluginHandler<PluginTriggerInput>>;
  /**
   * Functions the plugin's own surfaces call: an embedded surface with `atd.call(name, input)`, a
   * `window` or `panel` page through `api` of `@atd/app-kit/client`. Input and result are JSON;
   * one call carries at most 4 MiB. Names are function names (`[A-Za-z_][A-Za-z0-9_]*`).
   */
  api?: Record<string, PluginHandler<never>>;
}
