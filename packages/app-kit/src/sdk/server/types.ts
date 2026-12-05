import type { DatabaseSync } from 'node:sqlite';
import type {
  AgentRunChunk,
  AgentRunInput,
  AgentRunOutput,
  AiGenerateInput,
  AiGenerateOutput,
  AiStreamChunk,
  AppCapabilityOpInput,
  AppCapabilityOpName,
  AppCapabilityOpOutput,
} from '../../contracts.ts';
import type { WidgetDefinition } from './widgets.ts';

/*
 * The backend context. `runtime/context.mjs` implements it inside the sandboxed child; app code
 * only sees these types, so the runtime (shipped with the service) can evolve without rebuilding
 * published app versions. Capability inputs and outputs are the service's capability operations
 * (`@atd/agent-contracts` `APP_CAPABILITY_OPS`).
 */

/**
 * A streamed response: iterate it for chunks; `result` settles with the final value (and rejects
 * when the request fails). Leaving the loop early or calling `cancel` stops it.
 */
export interface StreamHandle<Chunk, Result> extends AsyncIterable<Chunk> {
  readonly result: Promise<Result>;
  cancel(): void;
}

/** A capability operation that answers once. */
type Op<N extends AppCapabilityOpName> = (
  input: AppCapabilityOpInput<N>,
) => Promise<AppCapabilityOpOutput<N>>;

/** A small JSON key-value store in the app's data directory (`kv.db`). */
export interface KeyValueStore {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  delete(key: string): boolean;
  keys(prefix?: string): string[];
}

export interface FileEntry {
  name: string;
  isDirectory: boolean;
  size: number;
}
/** Files under `<dataDir>/files`; paths are relative to it and may not leave it. */
export interface AppFiles {
  read(path: string): Uint8Array;
  readText(path: string): string;
  write(path: string, data: string | Uint8Array): void;
  delete(path: string): boolean;
  exists(path: string): boolean;
  list(dir?: string): FileEntry[];
}

export interface AppLog {
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

/**
 * The parts of `fetch`'s `RequestInit` that `ctx.net.fetch` carries. Requests carry no cookies
 * or stored credentials, only the headers set here; the service owns transport headers such as
 * `host` and `content-length` and refuses a request that sets one.
 */
export interface NetFetchInit {
  /** `GET` when absent. */
  method?: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  headers?: Headers | Record<string, string> | [string, string][];
  /**
   * Text (a string, or form fields as URL-encoded text) or bytes, at most 2 MiB; GET and HEAD
   * carry none. As with `fetch`, a string defaults the content type to plain text.
   */
  body?: string | URLSearchParams | ArrayBuffer | ArrayBufferView;
  /** Aborts the request; `AbortSignal.timeout(ms)` works as it does with `fetch`. */
  signal?: AbortSignal;
}

export interface BackendContext {
  readonly appId: string;
  /** The app's only writable directory, shared by every version. */
  readonly dataDir: string;
  /** Model calls through the user's configured providers (needs the `ai` capability). */
  readonly ai: {
    generate(input: AiGenerateInput): Promise<AiGenerateOutput>;
    stream(input: AiGenerateInput): StreamHandle<AiStreamChunk, AiGenerateOutput>;
  };
  readonly agent: {
    /** Runs an agent task (with the app's origin) through the user's permission gate. */
    run(input: AgentRunInput): StreamHandle<AgentRunChunk, AgentRunOutput>;
  };
  readonly memory: {
    search: Op<'memory.search'>;
    read: Op<'memory.read'>;
    write: Op<'memory.write'>;
  };
  readonly mcp: {
    listTools: Op<'mcp.listTools'>;
    callTool: Op<'mcp.callTool'>;
  };
  readonly web: {
    search: Op<'web.search'>;
    fetch: Op<'web.fetch'>;
  };
  readonly net: {
    /**
     * Fetches `url` through Atd, which is how a backend reaches the internet: the global `fetch`
     * has no network and fails. Only the hosts the app names in `atd-app.json` under
     * `network.hosts` (`api.example.com`, or `*.example.com` for its subdomains) are reached,
     * redirects included, and only public addresses; the first request asks the user to allow
     * the app's network access. Use it like `fetch`: it resolves with a `Response` (its `url` is
     * the final URL), whose body is at most 2 MiB. It rejects with `app_capability_denied` for a host the app does not
     * name or the user did not allow, `upstream_failed` when the request itself failed, and
     * `payload_too_large` past 2 MiB.
     */
    fetch(url: string | URL, init?: NetFetchInit): Promise<Response>;
  };
  /** `<dataDir>/app.db`, opened on first use. Migrate idempotently in `onStart`. */
  readonly db: DatabaseSync;
  readonly kv: KeyValueStore;
  readonly files: AppFiles;
  readonly events: {
    /** Delivers `data` to pages subscribed to `channel` (`events.subscribe` in the client SDK). */
    publish(channel: string, data?: unknown): void;
  };
  readonly widgets: {
    /** Asks the service to re-render one widget (or all) after the data behind it changed. */
    reload(widgetId?: string): void;
  };
  readonly log: AppLog;
}

/** The context of one api call: the backend context plus the call's cancellation signal. */
export interface CallContext extends BackendContext {
  readonly signal: AbortSignal;
}

/**
 * An api function. It returns a value (a plain call), or an async iterable whose items stream to
 * the page as chunks; a generator's return value becomes the stream's result. Inputs and results
 * are JSON plus `Uint8Array`s.
 */
export type ApiHandler = (input: never, ctx: CallContext) => unknown;
export type ApiMap = Record<string, ApiHandler>;

export interface BackendDefinition<Api extends ApiMap = ApiMap> {
  api: Api;
  widgets?: WidgetDefinition[];
  /** Runs before the backend reports ready; a throw fails the start. */
  onStart?: (ctx: BackendContext) => void | Promise<void>;
  /** Runs when the service stops the backend (bounded by a short timeout). */
  onStop?: (ctx: BackendContext) => void | Promise<void>;
}
