import type { FastifyReply } from 'fastify';
import { Compile } from 'typebox/compile';
import {
  AppApiNameSchema,
  type ErrorCode,
  type ErrorEnvelope,
  type PluginSurfaceInvokeRequest,
  type PluginSurfaceInvokeResponse,
} from '@atd/agent-contracts';
import type { CapabilityBroker } from '../../capabilities/broker.js';
import type { CapabilityCaller } from '../../capabilities/caller.js';
import { CapabilityFailure } from '../../capabilities/errors.js';
import { withSurfaceHostContext } from '../../capabilities/modules/agent-message.js';
import { ConflictError } from '../../errors.js';
import type { Logger } from '../../logging.js';
import { PluginHost } from '../host.js';
import type { PluginRuntimes } from '../runtime/index.js';
import { findSurface } from './catalog.js';

const ApiName = Compile(AppApiNameSchema);

export interface SurfaceInvokeDeps {
  dataDir: string;
  log: Logger;
  broker: CapabilityBroker;
  runtimes: PluginRuntimes;
}

/**
 * One invoke of a plugin surface (C36 R3). The caller is the surface the path names, `{kind:
 * 'plugin-surface', pluginId, surfaceId}`, never anything the body says; the body only picks the
 * target and carries the host's context. The surface must be an effective surface of its plugin:
 * - `capability`: the op through the broker, which checks the plugin's declarations and consents
 *   and audits the call. The renderer's engagement gate covers gesture ops (C36 host rules); the
 *   broker grants `gesture`-tier ops to a plugin surface without a gesture check of its own.
 * - `api`: the runtime's `api` function, at the revision the instance shows.
 * - `send`: the runtime's `surface` event with `input` as its data, once the runtime is up, so a
 *   send is not lost to a runtime that was idle.
 * Runtime failures reject with `RuntimeFailure` (the route maps them, C26); capability failures
 * with `CapabilityFailure` (`answerCapabilityFailure`).
 */
export async function invokeSurface(
  deps: SurfaceInvokeDeps,
  path: { pluginId: string; surface: string },
  request: PluginSurfaceInvokeRequest,
  signal: AbortSignal,
): Promise<PluginSurfaceInvokeResponse> {
  const host = await PluginHost.for(deps.dataDir, deps.log);
  const found = await findSurface(host, await host.view(), {
    ...path,
    ...(request.revision === undefined ? {} : { revision: request.revision }),
  });
  if (!found.available)
    throw new ConflictError('This plugin surface is turned off or no longer installed.');
  const { target } = request;
  if (target.kind === 'capability') {
    const caller: CapabilityCaller = {
      kind: 'plugin-surface',
      pluginId: path.pluginId,
      surfaceId: path.surface,
    };
    const context = {
      type: found.component.type,
      ...(request.context?.taskId === undefined ? {} : { taskId: request.context.taskId }),
    };
    const value = await withSurfaceHostContext(context, () =>
      deps.broker.invoke(caller, target.op, request.input ?? {}, { signal }),
    );
    return { value: value ?? null };
  }
  if (target.kind === 'api' && !ApiName.Check(target.name))
    throw new TypeError('The target names no api function a runtime can define.');
  const lease = await deps.runtimes.acquire({
    pluginId: path.pluginId,
    ...(request.revision === undefined ? {} : { revision: request.revision }),
  });
  try {
    if (target.kind === 'api') {
      const value = await lease.call({ kind: 'api', name: target.name }, request.input ?? null, {
        signal,
      });
      return { value: value ?? null };
    }
    deps.runtimes.push(path.pluginId, {
      kind: 'surface',
      surface: path.surface,
      data: request.input ?? null,
    });
    return { value: null };
  } finally {
    lease.release();
  }
}

/**
 * HTTP answers for capability failures: the broker's and the hosts' codes, each as the nearest
 * service error code (the envelope's codes are a closed set). The code a surface reads in its
 * refusal's `data.code` is therefore the service code, and a consent's remedy is not carried.
 */
const CAPABILITY_ANSWERS: ReadonlyMap<string, readonly [number, ErrorCode]> = new Map([
  ['bad_request', [400, 'bad_request']],
  ['capability_denied', [403, 'forbidden']],
  ['not_found', [404, 'not_found']],
  ['auth_required', [409, 'auth_required']],
  ['capability_gone', [410, 'gone']],
  ['payload_too_large', [413, 'payload_too_large']],
  ['upstream_failed', [502, 'upstream_failed']],
  ['capability_unavailable', [503, 'runtime_unavailable']],
  ['timeout', [504, 'runtime_timeout']],
]);

/** Runs `call` and answers a `CapabilityFailure` it throws; other errors keep going. */
export async function answeringCapabilityFailures<T>(
  reply: FastifyReply,
  call: () => Promise<T>,
): Promise<T | FastifyReply> {
  try {
    return await call();
  } catch (error) {
    if (!(error instanceof CapabilityFailure)) throw error;
    const [status, code] = CAPABILITY_ANSWERS.get(error.code) ?? [500, 'internal'];
    const envelope: ErrorEnvelope = { error: { code, message: error.message.slice(0, 4000) } };
    return reply.code(error.code === 'cancelled' ? 499 : status).send(envelope);
  }
}
