// @ts-check
/**
 * The facade plugin handlers get as `atd` (`definePlugin`, plan T3.6; typed in
 * `src/sdk/plugin/`). Settings and the language arrive as pushes from the service once the runtime
 * reported ready and before its first request; `atd.t` reads the plugin's own locale tables from
 * its revision directory. Every capability goes through `capabilities.call/stream/subscribe(op, …)`,
 * which the typed facades wrap; the service answers each as a `plugin-runtime` caller of this
 * plugin, so a facade adds types, never authority. `net.fetch` is the only network a sandboxed
 * runtime has (D15). `views.open` and `surfaces.open` are `ui.open` calls (U6).
 */
import fs from 'node:fs';
import path from 'node:path';
import { capCall, capStream, capSubscribe, send } from './ipc.mjs';

/** @typedef {import('../src/contracts.ts').RuntimeEvent} RuntimeEvent */
/** @typedef {Readonly<Record<string, unknown>>} Values */

/** A language tag as plugin-kit accepts locale file names; it never names a path. */
const LANGUAGE_TAG = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/;
const PLACEHOLDER = /\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g;

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** @param {string} file @returns {unknown} */
function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/**
 * The plugin's locale tables (`extensions["best.atd"].locales` in its `plugin.json`), read once
 * per language on first use. A directory outside the revision, or a table that cannot be read, is
 * no table.
 * @param {string} versionDir
 * @returns {(language: string) => Record<string, unknown> | null}
 */
function localeTables(versionDir) {
  /** @type {string | null | undefined} */
  let dir;
  /** @type {Map<string, Record<string, unknown> | null>} */
  const tables = new Map();
  const localesDir = () => {
    if (dir !== undefined) return dir;
    const manifest = readJson(path.join(versionDir, 'plugin.json'));
    const extensions = isRecord(manifest) ? manifest.extensions : undefined;
    const atd = isRecord(extensions) ? extensions['best.atd'] : undefined;
    const raw = isRecord(atd) ? atd.locales : undefined;
    const resolved = typeof raw === 'string' ? path.resolve(versionDir, raw) : '';
    dir = resolved.startsWith(versionDir + path.sep) ? resolved : null;
    return dir;
  };
  return (language) => {
    const known = tables.get(language);
    if (known !== undefined) return known;
    const base = localesDir();
    const table =
      base && LANGUAGE_TAG.test(language) ? readJson(path.join(base, `${language}.json`)) : null;
    const loaded = isRecord(table) ? table : null;
    tables.set(language, loaded);
    return loaded;
  };
}

/**
 * @param {{
 *   runtimeId: string,
 *   dataDir: string,
 *   versionDir: string,
 *   storage: object,
 *   logger: { info: (...args: unknown[]) => void, warn: (...args: unknown[]) => void, error: (...args: unknown[]) => void },
 *   publish: (channel: string, data?: unknown) => void,
 * }} options
 */
export function createPluginAtd({ runtimeId, dataDir, versionDir, storage, logger, publish }) {
  /** @type {Values} */
  let values = {};
  let language = 'en';
  /** @type {(values: Values) => void} */
  let settle = () => undefined;
  /** @type {Promise<Values>} */
  const ready = new Promise((resolve) => {
    settle = resolve;
  });
  /** @type {Set<(values: Values) => void>} */
  const settingsListeners = new Set();
  /** @type {Set<(event: RuntimeEvent) => void>} */
  const listeners = new Set();
  const tableFor = localeTables(versionDir);

  /** @param {string} key @param {Readonly<Record<string, string | number | boolean>>} [params] */
  function t(key, params) {
    const base = language.split('-')[0] ?? language;
    let text = key;
    for (const candidate of [language, base, 'en']) {
      const table = tableFor(candidate);
      const entry = table && Object.hasOwn(table, key) ? table[key] : undefined;
      if (typeof entry === 'string') {
        text = entry;
        break;
      }
    }
    if (!params) return text;
    return text.replace(PLACEHOLDER, (whole, name) =>
      Object.hasOwn(params, name) ? String(params[name]) : whole,
    );
  }

  /** @param {string} op */
  const call = (op) => (/** @type {unknown} */ input) => capCall(op, input);
  /** @param {string} op */
  const stream = (op) => (/** @type {unknown} */ input) => capStream(op, input);
  /**
   * `ui.open` for one of the plugin's own views or surfaces; the service allows it only while a
   * command the user started is running.
   * @param {'view' | 'surface'} kind
   */
  const open =
    (kind) =>
    (/** @type {string} */ name, /** @type {{ context?: unknown } | undefined} */ options) =>
      capCall('ui.open', {
        target: kind === 'view' ? { kind, view: name } : { kind, surface: name },
        ...(options?.context === undefined ? {} : { context: options.context }),
      }).then(() => undefined);

  const atd = {
    pluginId: runtimeId,
    dataDir,
    storage,
    settings: {
      current: () => values,
      get: (/** @type {string} */ key) => (Object.hasOwn(values, key) ? values[key] : undefined),
      ready: () => ready,
      /** @param {(values: Values) => void} listener */
      onChange(listener) {
        settingsListeners.add(listener);
        return () => settingsListeners.delete(listener);
      },
    },
    get language() {
      return language;
    },
    t,
    log: logger,
    /** @param {(event: RuntimeEvent) => void} listener */
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    events: { publish },
    views: {
      refresh: (/** @type {string} */ view) => send({ t: 'publish', kind: 'view', view }),
      open: open('view'),
    },
    surfaces: { open: open('surface') },
    capabilities: { call: capCall, stream: capStream, subscribe: capSubscribe },
    ai: { generate: call('ai.generate'), stream: stream('ai.stream') },
    agent: {
      run: stream('agent.run'),
      tasks: { create: call('agent.tasks.create'), continue: call('agent.tasks.continue') },
    },
    memory: {
      search: call('memory.search'),
      read: call('memory.read'),
      write: call('memory.write'),
    },
    mcp: { listTools: call('mcp.listTools'), callTool: call('mcp.callTool') },
    web: { search: call('web.search'), fetch: call('web.fetch') },
    net: { fetch: call('net.fetch') },
    notifications: { show: call('notifications.show') },
    status: { set: call('status.set') },
    resources: { read: call('resources.read'), write: call('resources.write') },
    files: { pick: call('files.pick'), save: call('files.save'), import: call('files.import') },
    clipboard: { read: call('clipboard.read'), write: call('clipboard.write') },
    selection: { read: call('selection.read') },
    links: { open: call('links.open') },
  };

  /** @param {() => void} notify */
  const safely = (notify) => {
    try {
      notify();
    } catch (error) {
      logger.error('A runtime event listener failed:', error);
    }
  };

  return {
    atd,
    /**
     * Applies one push from the service, then tells the listeners; a listener that throws is
     * logged and never stops the others.
     * @param {RuntimeEvent} event
     */
    receive(event) {
      if (event.kind === 'settings') {
        values = event.values;
        settle(values);
        for (const listener of settingsListeners) safely(() => listener(values));
      }
      if (event.kind === 'language') language = event.language;
      for (const listener of listeners) safely(() => listener(event));
    },
    /**
     * The first request arrived: the service pushes settings before any, so none came (it could
     * not read them), and `settings.ready()` stops waiting with what there is.
     */
    serving() {
      settle(values);
    },
  };
}
