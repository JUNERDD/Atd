// @ts-check
/**
 * Entry of a runtime child, a plugin runtime or an app backend (IPC v2, `@atd/agent-contracts`
 * `plugin-runtime.ts`): `bootstrap.mjs <versionDir> <entry>` as `runtimeSpawnSpec` launches it,
 * with cwd = its data directory and an IPC channel to the service. It loads the entry, whose
 * default export is a `definePlugin` or a `defineBackend` result, runs `onStart`, reports `ready`
 * with everything it registered, then serves the service's requests and pushes until the service
 * stops it. Any uncaught error is logged to the service and ends the process with a nonzero code
 * so the service records a crash.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createContext } from './context.mjs';
import { answerCap, send, toWireError, WireFailure } from './ipc.mjs';
import { guardFetch } from './net.mjs';
import { fromWire, toWire } from './wire.mjs';

/** @typedef {import('../src/sdk/server/types.ts').CallContext} CallContext */
/** @typedef {import('../src/sdk/server/widgets.ts').WidgetDefinition} WidgetDefinition */
/** @typedef {import('../src/contracts.ts').RuntimeParentMessage} ParentMessage */
/** @typedef {import('../src/contracts.ts').RuntimeRegistry} RuntimeRegistry */
/** @typedef {import('../src/contracts.ts').RuntimeShutdownReason} ShutdownReason */
/** @typedef {(input: unknown, context: object) => unknown} Handler */

/**
 * The mark `definePlugin` (plan T3.6) sets on its result. A definition without it is a
 * `defineBackend` one: only `api`, `widgets`, `onStart` and `onStop` are read, and its handlers
 * get the app `ctx` instead of the plugin `atd`.
 */
const PLUGIN_MARK = Symbol.for('atd.definePlugin');
/** Which table a `call` target runs from. */
const TARGET_TABLES = /** @type {const} */ ({
  api: 'api',
  command: 'commands',
  tool: 'tools',
  view: 'views',
  trigger: 'triggers',
});
const STOP_TIMEOUT_MS = 5000;

/** Reports a fatal error and exits nonzero once the report is out (or after a second). */
function fatal(/** @type {unknown} */ error) {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`${message}\n`);
  const exit = () => process.exit(1);
  setTimeout(exit, 1000).unref();
  try {
    process.send?.({ t: 'log', level: 'error', message: message.slice(0, 16000) }, exit);
  } catch {
    exit();
  }
}
process.on('uncaughtException', fatal);
process.on('unhandledRejection', fatal);

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isObject = (value) => value !== null && typeof value === 'object';

/** @param {unknown} value @returns {value is AsyncIterable<unknown>} */
function isAsyncIterable(value) {
  return isObject(value) && Symbol.asyncIterator in value;
}

/**
 * One handler table of the definition; every entry must be a function.
 * @param {Record<string, unknown>} definition
 * @param {string} key
 * @returns {Record<string, Handler>}
 */
function tableOf(definition, key) {
  const table = definition[key];
  if (table === undefined) return {};
  if (!isObject(table)) throw new Error(`\`${key}\` must be an object of functions.`);
  for (const [name, fn] of Object.entries(table))
    if (typeof fn !== 'function') throw new Error(`\`${key}.${name}\` is not a function.`);
  return /** @type {Record<string, Handler>} */ (table);
}

const [versionDir, entryPath] = process.argv.slice(2);
if (!versionDir || !entryPath || !process.send) {
  throw new Error('Usage: bootstrap.mjs <versionDir> <entry>, spawned with an IPC channel.');
}
guardFetch();
const loaded = await import(pathToFileURL(path.join(versionDir, entryPath)).href);
const exported = loaded.default;
const plugin = isObject(exported) && Reflect.get(exported, PLUGIN_MARK) === true;
if (!isObject(exported) || (!plugin && !isObject(exported.api))) {
  throw new Error(
    `${entryPath} must \`export default definePlugin({ … })\` or \`defineBackend({ api: { … } })\`.`,
  );
}
const tables = {
  api: tableOf(exported, 'api'),
  commands: plugin ? tableOf(exported, 'commands') : {},
  tools: plugin ? tableOf(exported, 'tools') : {},
  hooks: plugin ? tableOf(exported, 'hooks') : {},
  views: plugin ? tableOf(exported, 'views') : {},
  triggers: plugin ? tableOf(exported, 'triggers') : {},
};
const widgetList = /** @type {WidgetDefinition[]} */ (exported.widgets ?? []);
const widgets = new Map(widgetList.map((widget) => [widget.id, widget]));
const onStart = /** @type {((context: object) => unknown) | undefined} */ (exported.onStart);
const onStop = /** @type {((context: object, reason: ShutdownReason) => unknown) | undefined} */ (
  exported.onStop
);

const runtime = createContext({
  runtimeId: process.env.ATD_RUNTIME_ID ?? process.env.ATD_APP_ID ?? '',
  dataDir: fs.realpathSync.native(process.cwd()),
  versionDir: fs.realpathSync.native(versionDir),
});
/** What handlers get: the plugin facade, or the app backend context. */
const base = plugin ? runtime.atd : runtime.ctx;
/** In-flight `call`, `hook` and `widget` requests by id, so `cancel` and stopping abort them. */
/** @type {Map<string, AbortController>} */
const inflight = new Map();

/**
 * Serves one request: `run` gets the request's signal; its value (or failure) is the `result`. A
 * cancelled request sends nothing more, the service stopped waiting for it.
 * @param {string} id
 * @param {string} failureCode
 * @param {(signal: AbortSignal) => Promise<unknown>} run
 */
async function serve(id, failureCode, run) {
  runtime.serving();
  const controller = new AbortController();
  inflight.set(id, controller);
  try {
    const value = await run(controller.signal);
    if (!controller.signal.aborted)
      send({ t: 'result', id, ok: true, value: toWire(value ?? null) });
  } catch (error) {
    // A value over the IPC limit fails here too, as `payload_too_large`.
    if (!controller.signal.aborted)
      send({ t: 'result', id, ok: false, error: toWireError(error, failureCode) });
  } finally {
    inflight.delete(id);
  }
}

/** The handler context of one request: the base plus its cancellation signal. */
const contextFor = (/** @type {AbortSignal} */ signal) =>
  Object.create(base, { signal: { value: signal, enumerable: true } });

/**
 * Runs one registered function. A plain value becomes the result; an async iterable streams its
 * items as chunks when the caller asked for a stream (its generator return value is the result),
 * or is collected into an array otherwise.
 * @param {Extract<ParentMessage, { t: 'call' }>} message
 */
function serveCall(message) {
  const { kind, name } = message.target;
  return serve(message.id, 'app_error', async (signal) => {
    const table = tables[TARGET_TABLES[kind]];
    const fn = Object.hasOwn(table, name) ? table[name] : undefined;
    if (!fn) throw new WireFailure('not_found', `No ${kind} function "${name}".`);
    const output = await Reflect.apply(fn, table, [fromWire(message.input), contextFor(signal)]);
    if (!isAsyncIterable(output)) return output;
    const iterator = output[Symbol.asyncIterator]();
    const chunks = [];
    for (;;) {
      if (signal.aborted) {
        await iterator.return?.();
        throw new WireFailure('cancelled', 'The call was cancelled.');
      }
      const step = await iterator.next();
      if (step.done) return message.stream ? step.value : chunks;
      if (message.stream) send({ t: 'chunk', id: message.id, data: toWire(step.value) });
      else chunks.push(step.value);
    }
  });
}

/** @param {Extract<ParentMessage, { t: 'hook' }>} message */
function serveHook(message) {
  return serve(message.id, 'hook_error', async (signal) => {
    const fn = Object.hasOwn(tables.hooks, message.event) ? tables.hooks[message.event] : undefined;
    if (!fn) throw new WireFailure('not_found', `No hook for "${message.event}".`);
    return Reflect.apply(fn, tables.hooks, [fromWire(message.payload), contextFor(signal)]);
  });
}

/**
 * Renders one widget; its context carries the request's `signal` like a call's, so a render the
 * service cancelled can stop early. The service validates the timeline against the widget schema.
 * @param {Extract<ParentMessage, { t: 'widget' }>} message
 */
function serveWidget(message) {
  return serve(message.id, 'widget_error', async (signal) => {
    const widget = widgets.get(message.widgetId);
    if (!widget) throw new WireFailure('not_found', `No widget "${message.widgetId}".`);
    const options = { family: message.family, config: message.config, signal };
    return widget.render(/** @type {CallContext} */ (contextFor(signal)), options);
  });
}

let stopping = false;
/**
 * Aborts what is in flight, runs `onStop` (bounded), closes storage and exits: on the service's
 * `shutdown`, its SIGTERM (after the grace) or a lost channel.
 * @param {ShutdownReason} reason
 */
async function stop(reason) {
  if (stopping) return;
  stopping = true;
  for (const controller of inflight.values()) controller.abort();
  try {
    await Promise.race([
      Promise.resolve(onStop?.(base, reason)),
      new Promise((resolve) => setTimeout(resolve, STOP_TIMEOUT_MS).unref()),
    ]);
  } finally {
    runtime.close();
    process.exit(0);
  }
}

process.on('message', (/** @type {ParentMessage} */ message) => {
  switch (message.t) {
    case 'call':
      void serveCall(message);
      return;
    case 'hook':
      void serveHook(message);
      return;
    case 'widget':
      void serveWidget(message);
      return;
    case 'event':
      runtime.receive(message.event);
      return;
    case 'cancel':
      inflight.get(message.id)?.abort();
      return;
    case 'capChunk':
    case 'capResult':
      answerCap(message);
      return;
    case 'shutdown':
      void stop(message.reason);
      return;
  }
});
process.on('SIGTERM', () => void stop('service'));
process.on('disconnect', () => void stop('service'));

await onStart?.(base);
/** @type {RuntimeRegistry} */
const registry = {
  api: Object.keys(tables.api),
  commands: Object.keys(tables.commands),
  tools: Object.keys(tables.tools),
  hooks: Object.keys(tables.hooks),
  views: Object.keys(tables.views),
  triggers: Object.keys(tables.triggers),
  widgets: [...widgets.values()].map(({ id, title, description, families, refreshMinutes }) => ({
    id,
    title,
    description,
    families,
    refreshMinutes,
  })),
};
send({ t: 'ready', protocol: 2, registry });
