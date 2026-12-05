import { realpath } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { Compile } from 'typebox/compile';
import {
  AppApiNameSchema,
  APP_STREAM_CONTENT_TYPE,
  isStandaloneSurfaceType,
  parse,
  PLUGIN_SURFACE_API_ROUTE,
  PLUGIN_SURFACE_EVENTS_ROUTE,
  PLUGIN_SURFACE_HOST_ROUTE,
  PLUGIN_SURFACE_INVOKE_MAX_BYTES,
  pluginSurfaceMaterial,
  pluginSurfaceWindow,
  RuntimeIdSchema,
  type AppError,
  type AppStreamLine,
  type ErrorEnvelope,
  type PluginSurfaceHost,
} from '@atd/agent-contracts';
import { ItemNameSchema } from '@atd/plugin-kit';
import { ConflictError } from '../../errors.js';
import { LedgerNotFound } from '../../ledger.js';
import type { Logger } from '../../logging.js';
import { SHELL_ROUTE } from '../../relay-routes.js';
import { PluginHost } from '../host.js';
import { pluginTextLanguage } from '../item-text.js';
import { RuntimeFailure } from '../runtime/errors.js';
import { answeringRuntimeFailures, runtimeHttpFailure } from '../runtime/http-failure.js';
import type { PluginRuntimes } from '../runtime/index.js';
import { findSurface, surfaceTitle, type FoundSurface } from './catalog.js';
import { PluginDataStores } from './data-stores.js';
import { clientGone } from './embedded-routes.js';

const ApiName = Compile(AppApiNameSchema);
/** SSE comment interval that keeps idle event streams open through the shell. */
const HEARTBEAT_MS = 25_000;

export interface StandaloneRouteDeps {
  dataDir: string;
  log: Logger;
  runtimes: PluginRuntimes;
}

type SurfaceParams = { Params: { id: string; surface: string } };

/** The effective standalone surface of the path; embedded types read as unknown. */
async function standaloneSurface(deps: StandaloneRouteDeps, params: SurfaceParams['Params']) {
  const pluginId = parse(RuntimeIdSchema, params.id);
  const surface = parse(ItemNameSchema, params.surface);
  const host = await PluginHost.for(deps.dataDir, deps.log);
  const found = await findSurface(host, await host.view(), { pluginId, surface });
  const { type } = found.component;
  if (!isStandaloneSurfaceType(type)) throw new LedgerNotFound('Surface', surface);
  if (!found.available)
    throw new ConflictError('This plugin surface is turned off or its plugin cannot run here.');
  return { host, found, type };
}

/**
 * The real folder of the revision that holds the surface's document, or null when the document is
 * not a file inside the revision. The shell serves the page from there.
 */
async function documentFolder(host: PluginHost, found: FoundSurface): Promise<string | null> {
  const { document } = found.component;
  const fs = host.installer.revisionFs(found.installed.id, found.revision);
  if ((await fs.stat(document).catch(() => null)) !== 'file') return null;
  const revisionDir = await realpath(
    host.installer.revisionDir(found.installed.id, found.revision),
  );
  const folder = path.posix.dirname(document).split('/');
  const webRoot = await realpath(path.join(revisionDir, ...folder)).catch(() => null);
  if (webRoot === null) return null;
  const relative = path.relative(revisionDir, webRoot);
  return relative.startsWith('..') || path.isAbsolute(relative) ? null : webRoot;
}

/**
 * The shell's routes for standalone plugin surfaces (C36 R5–R7), which it hosts like user apps:
 * how to host one (R5), its page's runtime `api` calls (R6, JSON, or NDJSON when the request
 * accepts it) and its runtime's publications as server-sent events (R7). They mirror the app
 * routes (apps/runtime-routes.ts) with the surface in the path; a client that goes away cancels
 * its call. Answers the set of stream closers the server runs on close.
 */
export function registerStandaloneRoutes(
  app: FastifyInstance,
  deps: StandaloneRouteDeps,
): Set<() => void> {
  const streams = new Set<() => void>();

  app.get<SurfaceParams>(PLUGIN_SURFACE_HOST_ROUTE, SHELL_ROUTE, async (request, reply) => {
    const { host, found, type } = await standaloneSurface(deps, request.params);
    const { document } = found.component;
    const webRoot = await documentFolder(host, found);
    if (webRoot === null) {
      const envelope: ErrorEnvelope = {
        error: {
          code: 'plugin_error',
          message: `The document ${document} of this surface is missing.`,
        },
      };
      return reply.code(422).send(envelope);
    }
    const title = surfaceTitle(found, await pluginTextLanguage(deps.dataDir, deps.log));
    const answer: PluginSurfaceHost = {
      runtimeId: found.installed.id,
      pluginName: found.pluginName,
      revision: found.revision,
      surface: found.component.name,
      type,
      title: title ?? found.pluginName,
      webRoot,
      entry: path.posix.basename(document),
      dataStoreId: await PluginDataStores.for(deps.dataDir).id(found.installed.id),
      window: pluginSurfaceWindow(found.component.window),
      material: pluginSurfaceMaterial(type, found.component.material),
    };
    return answer;
  });

  app.post<SurfaceParams & { Params: { name: string } }>(
    PLUGIN_SURFACE_API_ROUTE,
    { ...SHELL_ROUTE, bodyLimit: PLUGIN_SURFACE_INVOKE_MAX_BYTES },
    async (request, reply) => {
      const { found } = await standaloneSurface(deps, request.params);
      const { name } = request.params;
      if (!ApiName.Check(name)) throw new TypeError('Invalid api name.');
      const input: unknown = request.body ?? null;
      const signal = clientGone(reply);
      const stream = (request.headers.accept ?? '').includes(APP_STREAM_CONTENT_TYPE);
      return answeringRuntimeFailures(reply, async () => {
        // Acquired first, so a runtime that cannot start answers with an HTTP error.
        const lease = await deps.runtimes.acquire({ pluginId: found.installed.id });
        try {
          if (!stream) {
            const value = await lease.call({ kind: 'api', name }, input, { signal });
            return reply
              .header('content-type', 'application/json')
              .send(JSON.stringify(value ?? null));
          }
          return await streamCall(reply, (onChunk) =>
            lease.call({ kind: 'api', name }, input, { signal, onChunk }),
          );
        } finally {
          lease.release();
        }
      });
    },
  );

  app.get<SurfaceParams>(PLUGIN_SURFACE_EVENTS_ROUTE, SHELL_ROUTE, async (request, reply) => {
    const { found } = await standaloneSurface(deps, request.params);
    reply.hijack();
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    });
    reply.raw.write(': connected\n\n');
    const unsubscribe = deps.runtimes.subscribe(found.installed.id, (publication) => {
      if (publication.kind !== 'event') return;
      const { channel, data } = publication;
      reply.raw.write(`data: ${JSON.stringify({ channel, data })}\n\n`);
    });
    const heartbeat = setInterval(() => reply.raw.write(': ping\n\n'), HEARTBEAT_MS);
    const end = () => {
      clearInterval(heartbeat);
      unsubscribe();
      streams.delete(end);
      if (!reply.raw.writableEnded) reply.raw.end();
    };
    streams.add(end);
    reply.raw.once('close', end);
    return reply;
  });

  return streams;
}

/** An `api` call answered as NDJSON: its chunks, then its result or its error. */
async function streamCall(
  reply: FastifyReply,
  call: (onChunk: (data: unknown) => void) => Promise<unknown>,
): Promise<FastifyReply> {
  reply.hijack();
  reply.raw.writeHead(200, {
    'content-type': `${APP_STREAM_CONTENT_TYPE}; charset=utf-8`,
    'cache-control': 'no-cache',
  });
  const write = (line: AppStreamLine) => {
    if (!reply.raw.writableEnded) reply.raw.write(`${JSON.stringify(line)}\n`);
  };
  try {
    const value = await call((data) => write({ type: 'chunk', data }));
    write({ type: 'result', value: value ?? null });
  } catch (error) {
    write({ type: 'error', error: streamError(error) });
  } finally {
    reply.raw.end();
  }
  return reply;
}

function streamError(error: unknown): AppError {
  if (error instanceof RuntimeFailure) {
    const { code, message } = runtimeHttpFailure(error);
    return { code, message };
  }
  return { code: 'internal', message: 'The call could not be completed.' };
}
