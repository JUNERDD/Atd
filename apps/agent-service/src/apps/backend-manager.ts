import { stat } from 'node:fs/promises';
import path from 'node:path';
import { runtimeSpawnSpec, selfCheckSandbox, type SandboxSelfCheck } from '@atd/app-kit/node';
import { errorMessage, type RuntimeShutdownReason } from '@atd/agent-contracts';
import type { CapabilityBroker } from '../capabilities/index.js';
import type { Logger } from '../logging.js';
import { RuntimeCapabilities } from '../plugins/runtime/bridge.js';
import {
  RuntimeProcess,
  type RuntimeExit,
  type RuntimeHooks,
  type RuntimeWidgetFamily,
} from '../plugins/runtime/process.js';
import { appWireError } from '../plugins/runtime/wire-errors.js';
import { APP_BACKEND_ERRORS, type BackendBuild, type ReadyInfo } from './backend-process.js';
import type { AppDiagnostics } from './diagnostics.js';
import { backendUnavailable } from './errors.js';
import type { AppPaths } from './paths.js';
import type { AppBackendPort } from './plugin/backend-port.js';
import { backendLogSink, crashMessage, diagnoseBackend } from './plugin/runtime-logs.js';
import type { AppRecord } from './records.js';
import type { AppStore } from './store.js';
import { currentBuild } from './versions.js';

/** A backend with no call for this long stops (the window has no close signal to the service). */
export const IDLE_STOP_MS = 5 * 60 * 1000;
/** A backend started only to render widgets stops sooner. */
const WIDGET_IDLE_STOP_MS = 60 * 1000;
/** Crash backoff: at most this many crashes per window, then starts are refused until it passes. */
const CRASH_LIMIT = 3;
const CRASH_WINDOW_MS = 60 * 1000;
/** Default limit of a non-streaming api call; streaming calls have none. */
export const API_TIMEOUT_MS = 5 * 60 * 1000;

export interface BackendManagerDeps {
  paths: AppPaths;
  store: AppStore;
  diagnostics: AppDiagnostics;
  log: Logger;
  /**
   * Serves the backend's capability requests as the app's own (legacy-permissions.ts), through
   * the same bridge and SDK error codes as a migrated app's backend.
   */
  broker: CapabilityBroker;
  /** The backend of build `revision` reported its widgets (`ready`) or asked for a reload. */
  widgetsReady: (appId: string, revision: number, info: ReadyInfo) => void;
  widgetReload: (appId: string, widgetId: string | undefined) => void;
}

/** A backend child, the build it runs and its capability requests in flight. */
interface Running {
  child: RuntimeProcess;
  build: BackendBuild;
  caps: RuntimeCapabilities;
}

interface Entry {
  process: Running | null;
  starting: Promise<Running> | null;
  crashes: number[];
  idle: NodeJS.Timeout | null;
  apiCalls: number;
}

/**
 * The app backends (plan "后端运行时"): one sandboxed child per app (the runtime mechanics plugin
 * runtimes share, with outbound internet and no limits until plan T7), running the app's current
 * build (its revision, which an in-place build changes under the same version), started lazily
 * on the first call, stopped when idle, when a build is published (the next call starts that
 * one), when the app's data is cleared or the app deleted, and on service shutdown. Before the
 * first start of this service process, the sandbox self-check runs once; when it fails no
 * backend starts.
 * Unexpected exits are crashes: written to diagnostics, and after three within a minute starts
 * are refused until the minute has passed. Events the backends publish fan out to subscribers.
 */
export class AppBackends implements AppBackendPort {
  private readonly entries = new Map<string, Entry>();
  private readonly subscribers = new Map<string, Set<(channel: string, data: unknown) => void>>();
  private sandbox: Promise<SandboxSelfCheck> | null = null;
  private closed = false;

  constructor(private readonly deps: BackendManagerDeps) {}

  /** The running (or starting) backend of the app's current build. */
  async ensure(appId: string): Promise<RuntimeProcess> {
    if (this.closed) throw backendUnavailable('The service is stopping.');
    const entry = this.entry(appId);
    const app = this.deps.store.get(appId);
    const { revision } = app;
    // A starting backend is not ready for messages yet: wait for it before using it.
    if (entry.starting) {
      const starting = await entry.starting;
      if (starting.build.revision === revision && starting.child.alive) return starting.child;
    }
    const running = entry.process;
    if (running?.child.alive && running.build.revision === revision) return running.child;
    if (running?.child.alive) await this.stop(appId, 'revision');
    const start = this.start(app, entry);
    entry.starting = start;
    try {
      return (await start).child;
    } finally {
      if (entry.starting === start) entry.starting = null;
    }
  }

  /** Runs one api call; non-streaming calls time out after `API_TIMEOUT_MS`. */
  async call(
    appId: string,
    name: string,
    input: unknown,
    options: { signal?: AbortSignal; onChunk?: (data: unknown) => void },
  ): Promise<unknown> {
    const backend = await this.ensure(appId);
    const entry = this.entry(appId);
    entry.apiCalls += 1;
    this.touch(appId);
    try {
      return await backend.call({ kind: 'api', name }, input, {
        ...options,
        ...(options.onChunk ? {} : { timeoutMs: API_TIMEOUT_MS }),
      });
    } finally {
      this.touch(appId);
    }
  }

  /** Renders one widget family; starts the backend for it when needed. */
  async render(appId: string, widgetId: string, family: RuntimeWidgetFamily) {
    const backend = await this.ensure(appId);
    this.touch(appId);
    try {
      return await backend.renderWidget(widgetId, family, AbortSignal.timeout(30_000));
    } finally {
      this.touch(appId);
    }
  }

  /** Stops the app's backend, if any; the next call starts it again. */
  async stop(appId: string, reason: RuntimeShutdownReason = 'restart'): Promise<void> {
    const entry = this.entries.get(appId);
    if (!entry) return;
    if (entry.idle) clearTimeout(entry.idle);
    entry.idle = null;
    const starting = entry.starting ? await entry.starting.catch(() => null) : null;
    const running = entry.process ?? starting;
    entry.process = null;
    await running?.child.stop(reason);
  }

  /** Stops and forgets the app (deleted or its data cleared). */
  async forget(appId: string): Promise<void> {
    await this.stop(appId, 'removed');
    this.entries.delete(appId);
  }

  /** Stops every backend for the shutting-down service; nothing starts afterwards. */
  async stopAll(): Promise<void> {
    this.closed = true;
    await Promise.allSettled([...this.entries.keys()].map((appId) => this.stop(appId, 'service')));
  }

  /** Receives what the app's backend publishes with `ctx.events.publish`. */
  subscribe(appId: string, listener: (channel: string, data: unknown) => void): () => void {
    const listeners = this.subscribers.get(appId) ?? new Set();
    listeners.add(listener);
    this.subscribers.set(appId, listeners);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) this.subscribers.delete(appId);
    };
  }

  private entry(appId: string): Entry {
    let entry = this.entries.get(appId);
    if (!entry) {
      entry = {
        process: null,
        starting: null,
        crashes: [],
        idle: null,
        apiCalls: 0,
      };
      this.entries.set(appId, entry);
    }
    return entry;
  }

  private async start(app: AppRecord, entry: Entry): Promise<Running> {
    const { id: appId, currentVersion: version, revision } = app;
    const build: BackendBuild = { version, revision };
    const now = Date.now();
    entry.crashes = entry.crashes.filter((at) => now - at < CRASH_WINDOW_MS);
    if (entry.crashes.length >= CRASH_LIMIT) {
      const retry = new Date((entry.crashes[0] ?? now) + CRASH_WINDOW_MS).toISOString();
      throw backendUnavailable(
        `The app backend crashed ${CRASH_LIMIT} times in a minute; it can start again after ${retry}.`,
      );
    }
    const buildDir = await currentBuild(this.deps.paths, app);
    const server = await stat(path.join(buildDir, 'server', 'index.mjs')).catch(() => null);
    if (!server?.isFile()) throw backendUnavailable('This version of the app has no backend.');
    const check = await this.selfCheck();
    if (!check.ok) {
      await this.diagnose(
        appId,
        version,
        'The backend sandbox is unavailable on this system.',
        check.reason,
      );
      throw backendUnavailable(`App backends cannot run safely on this system: ${check.reason}`);
    }
    const spec = runtimeSpawnSpec({
      runtimeId: appId,
      versionDir: buildDir,
      entry: path.join('server', 'index.mjs'),
      dataDir: this.deps.paths.data(appId),
      profileDir: this.deps.paths.profilesDir,
      serviceRoot: this.deps.paths.dataDir,
      tier: 'sandboxed',
      network: 'internet',
    });
    entry.apiCalls = 0;
    // The requests answer the child they belong to, which exists once the constructor returns.
    let child: RuntimeProcess | undefined;
    const caps = new RuntimeCapabilities(this.deps.broker, appId, () => child, appWireError);
    child = new RuntimeProcess(spec, this.hooks(appId, build, entry, caps), APP_BACKEND_ERRORS);
    const running: Running = { child, build, caps };
    entry.process = running;
    try {
      const info = await running.child.ready;
      this.deps.widgetsReady(appId, revision, info);
      this.touch(appId);
      return running;
    } catch (error) {
      if (entry.process === running) entry.process = null;
      await running.child.stop('service');
      throw error;
    }
  }

  private hooks(
    appId: string,
    { version, revision }: BackendBuild,
    entry: Entry,
    caps: RuntimeCapabilities,
  ): RuntimeHooks {
    const logs = backendLogSink(this.deps.diagnostics, appId, version);
    return {
      capCall: (call) => caps.call(call),
      subscribe: (request) => caps.subscribe(request),
      cancelCap: (id) => caps.cancel(id),
      // An app backend publishes events only; it fills no views.
      publish: (publication) => {
        if (publication.kind !== 'event') return;
        for (const listener of this.subscribers.get(appId) ?? [])
          listener(publication.channel, publication.data);
      },
      log: (level: 'info' | 'warn' | 'error', message: string) => {
        if (level === 'info') return this.deps.log.debug('App backend output.', { appId, message });
        logs(level, message);
      },
      widgetReload: (widgetId: string | undefined) => this.deps.widgetReload(appId, widgetId),
      protocolError: (message: string) => void this.diagnose(appId, version, message),
      exit: (info: RuntimeExit) => {
        caps.endAll();
        if (entry.idle) clearTimeout(entry.idle);
        entry.idle = null;
        const running = entry.process;
        if (running?.build.revision === revision && !running.child.alive) entry.process = null;
        if (info.expected) return;
        entry.crashes.push(Date.now());
        void this.diagnose(appId, version, crashMessage(info), info.stderr);
      },
    };
  }

  /** Restarts the idle timer; a busy backend is checked again when its calls end. */
  private touch(appId: string): void {
    const entry = this.entries.get(appId);
    if (!entry?.process) return;
    if (entry.idle) clearTimeout(entry.idle);
    const delay = entry.apiCalls > 0 ? IDLE_STOP_MS : WIDGET_IDLE_STOP_MS;
    entry.idle = setTimeout(() => {
      entry.idle = null;
      const running = entry.process;
      if (running && running.child.inflight === 0 && running.caps.calls === 0)
        void this.stop(appId, 'idle');
      else this.touch(appId);
    }, delay);
    entry.idle.unref();
  }

  private selfCheck(): Promise<SandboxSelfCheck> {
    const workDir = path.join(this.deps.paths.workDir, 'selfcheck');
    this.sandbox ??= selfCheckSandbox({ workDir, network: 'internet' })
      .catch((error: unknown): SandboxSelfCheck => ({ ok: false, reason: errorMessage(error) }))
      .then((result) => {
        if (!result.ok)
          this.deps.log.error('The app backend sandbox self-check failed.', {
            reason: result.reason,
          });
        return result;
      });
    const check = this.sandbox;
    if (process.platform === 'win32') {
      void check.then((result) => {
        if (!result.ok && this.sandbox === check) this.sandbox = null;
      });
    }
    return check;
  }

  private diagnose(appId: string, version: number, message: string, detail?: string) {
    return diagnoseBackend(this.deps.diagnostics, appId, version, message, detail);
  }
}
