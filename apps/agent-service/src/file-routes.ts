import { homedir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  errorMessage,
  FileAttachRequestSchema,
  FileSearchRequestSchema,
  parse,
  ResourceImportRequestSchema,
  type ErrorCode,
  type FileAttachResponse,
  type FileSearchReply,
  type ResourceImportResponse,
} from '@atd/agent-contracts';
import { platformBackend, type SearchBackend } from './file-search/backend.js';
import {
  getLastNativeIndexLoadErrors,
  NativeIndexBackend,
  type NativeIndexDiagnostics,
} from './file-search/native-index.js';
import { AttachRefused, FileSearchService, SearchResultGone } from './file-search/service.js';
import type { Logger } from './logging.js';
import type { ResourceStore } from './resources.js';
import { AttachableRejected } from './resources/attachable-read.js';
import { importResources } from './resources/import.js';
import type { TelemetryService } from './telemetry/index.js';
import type { RouteExposure } from './route-exposure.js';

export interface FileRouteDeps {
  telemetry?: TelemetryService | undefined;
  resources: ResourceStore;
  /**
   * The service data dir; the file index keeps its store in `file-index/` below it, and file
   * search never offers a file inside it.
   */
  dataDir: string;
  /** Receives path-free reasons when the file index fails to open or to keep up. */
  log: Logger;
}

const renderer: { exposure: RouteExposure } = { exposure: 'renderer' };
const shell: { exposure: RouteExposure } = { exposure: 'shell' };

/**
 * How long after the service starts listening it resumes an index left on disk: the endpoint is
 * published and the recovered runs dispatched first, and readiness never waits for the index.
 */
const WARM_DELAY_MS = 2000;

const indexReadersByDataDir = new Map<string, () => NativeIndexDiagnostics>();

/** Passive readonly file-index diagnostics without starting or walking the home index. */
export function getFileIndexDiagnostics(dataDir: string): NativeIndexDiagnostics {
  if (process.platform !== 'darwin') {
    return { state: 'unsupported', loadErrorCode: null, loadErrors: [] };
  }
  const reader = indexReadersByDataDir.get(dataDir);
  if (reader) return reader();
  const last = getLastNativeIndexLoadErrors();
  return {
    state: last.loadErrorCode ? 'unsupported' : 'cold',
    loadErrorCode: last.loadErrorCode,
    loadErrors: last.loadErrors,
  };
}

/**
 * Files from the user's disk becoming resources. Search and attach-by-result-id serve the
 * renderer: it sees names, home-relative folders and opaque ids, never paths, and attach reads
 * only files a search issued. Import takes absolute paths, so only the shell may call it.
 */
export function registerFileRoutes(app: FastifyInstance, deps: FileRouteDeps): void {
  let activeBackend: SearchBackend | null = null;
  const search = new FileSearchService(
    () => {
      activeBackend = platformBackend(
        process.platform,
        path.join(deps.dataDir, 'file-index'),
        deps.log,
      );
      return activeBackend;
    },
    deps.resources,
    { home: homedir(), platform: process.platform, dataDir: deps.dataDir },
  );
  const readDiagnostics = (): NativeIndexDiagnostics => {
    if (activeBackend instanceof NativeIndexBackend) return activeBackend.diagnosticsStatus();
    const last = getLastNativeIndexLoadErrors();
    return {
      state: last.loadErrorCode ? 'unsupported' : 'cold',
      loadErrorCode: last.loadErrorCode,
      loadErrors: last.loadErrors,
    };
  };
  indexReadersByDataDir.set(deps.dataDir, readDiagnostics);
  let warm: NodeJS.Timeout | undefined;
  app.addHook('onListen', () => {
    warm = setTimeout(() => search.warm(), WARM_DELAY_MS).unref();
  });
  app.addHook('onClose', async () => {
    if (indexReadersByDataDir.get(deps.dataDir) === readDiagnostics) {
      indexReadersByDataDir.delete(deps.dataDir);
    }
    clearTimeout(warm);
    await search.close();
  });

  app.post('/v1/files/search', { config: renderer }, async (request, reply) => {
    const { channel, ...query } = parse(FileSearchRequestSchema, request.body);
    const observation = deps.telemetry?.capture();
    const started =
      observation?.active('advanced') && observation.active('performance')
        ? performance.now()
        : undefined;
    try {
      const result = (await search.search(channel, query)) satisfies FileSearchReply;
      observation?.observe('file_search', result.state);
      return result;
    } catch (error) {
      observation?.observe('file_search', 'failed');
      // FileSearchService replaces backend failures with a message that carries no path.
      return refuse(reply, 500, 'internal', errorMessage(error));
    } finally {
      if (
        started !== undefined &&
        observation?.active('advanced') &&
        observation.active('performance')
      )
        observation.duration('file_search_duration', performance.now() - started);
    }
  });

  app.post('/v1/files/attach', { config: renderer }, async (request, reply) => {
    const { channel, resultIds } = parse(FileAttachRequestSchema, request.body);
    const observation = deps.telemetry?.capture();
    try {
      const resources = await search.attach(channel, resultIds);
      observation?.observe('file_attach', 'completed');
      return { resources } satisfies FileAttachResponse;
    } catch (error) {
      observation?.observe('file_attach', error instanceof SearchResultGone ? 'gone' : 'failed');
      if (error instanceof SearchResultGone) return refuse(reply, 410, 'gone', error.message);
      // The file changed since the search: it no longer passes the rules or the scope.
      if (error instanceof AttachRefused || error instanceof AttachableRejected)
        return refuse(reply, 409, 'conflict', error.message);
      throw error;
    }
  });

  app.post('/v1/resources/import', { config: shell }, async (request) => {
    const { paths } = parse(ResourceImportRequestSchema, request.body);
    return (await importResources(deps.resources, paths)) satisfies ResourceImportResponse;
  });
}

function refuse(reply: FastifyReply, status: number, code: ErrorCode, message: string) {
  return reply.status(status).send({ error: { code, message } });
}
