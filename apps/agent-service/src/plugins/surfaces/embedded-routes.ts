import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  AppEventChannelSchema,
  isStandaloneSurfaceType,
  parse,
  PLUGIN_CHANNEL_ROUTE,
  PLUGIN_SURFACE_DESCRIBE_ROUTE,
  PLUGIN_SURFACE_DOCUMENT_ROUTE,
  PLUGIN_SURFACE_INVOKE_MAX_BYTES,
  PLUGIN_SURFACE_INVOKE_ROUTE,
  PluginIdSchema,
  PluginSurfaceDescribeQuerySchema,
  PluginSurfaceInvokeRequestSchema,
  PluginSurfaceRefSchema,
  type ErrorEnvelope,
  type PluginChannelRead,
  type PluginSurfaceDescription,
} from '@atd/agent-contracts';
import { ItemNameSchema } from '@atd/plugin-kit';
import { ConflictError } from '../../errors.js';
import { LedgerNotFound } from '../../ledger.js';
import { RENDERER_ROUTE, SHELL_ROUTE } from '../../relay-routes.js';
import { PluginHost } from '../host.js';
import { pluginTextLanguage } from '../item-text.js';
import { answeringRuntimeFailures } from '../runtime/http-failure.js';
import { SurfaceDocumentError } from './assemble.js';
import { findSurface, surfaceTitle, type FoundSurface, type SurfaceRef } from './catalog.js';
import type { SurfaceChannels } from './channels.js';
import type { SurfaceDocuments } from './documents.js';
import { answeringCapabilityFailures, invokeSurface, type SurfaceInvokeDeps } from './invoke.js';

export interface EmbeddedRouteDeps extends SurfaceInvokeDeps {
  documents: SurfaceDocuments;
  channels: SurfaceChannels;
}

/** An abort signal that fires when the client goes away before the response finished. */
export function clientGone(reply: FastifyReply): AbortSignal {
  const controller = new AbortController();
  reply.raw.once('close', () => {
    if (!reply.raw.writableFinished) controller.abort();
  });
  return controller.signal;
}

/** The surface `ref` names, which must be an embedded one; standalone types read as unknown. */
async function embeddedSurface(deps: EmbeddedRouteDeps, ref: SurfaceRef) {
  const host = await PluginHost.for(deps.dataDir, deps.log);
  const found = await findSurface(host, await host.view(), ref);
  const { type } = found.component;
  if (isStandaloneSurfaceType(type)) throw new LedgerNotFound('Surface', ref.surface);
  return { host, found, type };
}

/**
 * The routes of embedded plugin surfaces (C36): the document the shell serves at the view origin
 * (R1, shell only), whether a renderer may mount it (R2, which also says whether a `window` or
 * `panel` surface can open, without reading its page), a surface's invokes (R3) and its plugin's
 * channel values (R4). An embedded surface's describe, an invoke or a channel read marks the
 * plugin's surfaces active, so its publications are followed (channels.ts).
 */
export function registerEmbeddedRoutes(app: FastifyInstance, deps: EmbeddedRouteDeps): void {
  app.get<{ Params: { id: string; revision: string; surface: string } }>(
    PLUGIN_SURFACE_DOCUMENT_ROUTE,
    SHELL_ROUTE,
    async (request, reply) => {
      const { id, revision, surface } = request.params;
      const ref = parse(PluginSurfaceRefSchema, { pluginId: id, revision, surface });
      const { host, found, type } = await embeddedSurface(deps, ref);
      if (found.collected) throw new LedgerNotFound('Plugin revision', ref.revision);
      if (!found.available) throw unavailable();
      const document = await deps.documents.get(host, found, type);
      if (document instanceof SurfaceDocumentError) {
        const tooLarge = document.state === 'tooLarge';
        const envelope: ErrorEnvelope = {
          error: {
            code: tooLarge ? 'payload_too_large' : 'plugin_error',
            message: document.message,
          },
        };
        return reply.code(tooLarge ? 413 : 422).send(envelope);
      }
      return reply
        .header('content-type', 'text/html; charset=utf-8')
        .header('cache-control', 'no-store')
        .send(document.html);
    },
  );

  app.get<{ Params: { id: string; surface: string } }>(
    PLUGIN_SURFACE_DESCRIBE_ROUTE,
    RENDERER_ROUTE,
    async (request): Promise<PluginSurfaceDescription> => {
      const pluginId = parse(PluginIdSchema, request.params.id);
      const surface = parse(ItemNameSchema, request.params.surface);
      const { revision } = parse(PluginSurfaceDescribeQuerySchema, request.query);
      const host = await PluginHost.for(deps.dataDir, deps.log);
      const found = await findSurface(host, await host.view(), {
        pluginId,
        surface,
        ...(revision === undefined ? {} : { revision }),
      });
      const description = await describe(deps, found);
      const { type } = found.component;
      // A standalone surface's page is the shell's to load (R5): only whether it can open.
      if (isStandaloneSurfaceType(type))
        return { ...description, state: found.available ? 'ready' : 'unavailable' };
      deps.channels.follow(pluginId);
      if (!found.available) return { ...description, state: 'unavailable' };
      const document = await deps.documents.get(host, found, type);
      if (!(document instanceof SurfaceDocumentError))
        return { ...description, state: 'ready', bytes: document.bytes };
      return {
        ...description,
        state: document.state,
        ...(document.bytes === undefined ? {} : { bytes: document.bytes }),
      };
    },
  );

  app.post<{ Params: { id: string; surface: string } }>(
    PLUGIN_SURFACE_INVOKE_ROUTE,
    { ...RENDERER_ROUTE, bodyLimit: PLUGIN_SURFACE_INVOKE_MAX_BYTES },
    async (request, reply) => {
      const pluginId = parse(PluginIdSchema, request.params.id);
      const surface = parse(ItemNameSchema, request.params.surface);
      const body = parse(PluginSurfaceInvokeRequestSchema, request.body);
      deps.channels.follow(pluginId);
      const signal = clientGone(reply);
      return answeringRuntimeFailures(reply, () =>
        answeringCapabilityFailures(reply, () =>
          invokeSurface(deps, { pluginId, surface }, body, signal),
        ),
      );
    },
  );

  app.get<{ Params: { id: string; channel: string } }>(
    PLUGIN_CHANNEL_ROUTE,
    RENDERER_ROUTE,
    async (request): Promise<PluginChannelRead> => {
      const pluginId = parse(PluginIdSchema, request.params.id);
      const channel = parse(AppEventChannelSchema, request.params.channel);
      deps.channels.follow(pluginId);
      return deps.channels.read(pluginId, channel);
    },
  );
}

function unavailable(): ConflictError {
  return new ConflictError('This plugin surface is turned off or its plugin cannot run here.');
}

async function describe(
  deps: EmbeddedRouteDeps,
  found: FoundSurface,
): Promise<Omit<PluginSurfaceDescription, 'state'>> {
  const title = surfaceTitle(found, await pluginTextLanguage(deps.dataDir, deps.log));
  return {
    pluginId: found.installed.id,
    pluginName: found.pluginName,
    surface: found.component.name,
    type: found.component.type,
    ...(title === undefined ? {} : { title }),
    revision: found.revision,
  };
}
