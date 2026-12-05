import type { FastifyInstance } from 'fastify';
import {
  parse,
  PluginIdSchema,
  PluginTrustRequestSchema,
  type PluginRuntimeListResponse,
  type PluginRuntimeStatus,
  type PluginTrustDetails,
} from '@atd/agent-contracts';
import { Type } from 'typebox';
import { invalidateOffRoute } from '../../invalidate.js';
import { LedgerNotFound } from '../../ledger.js';
import { RENDERER_ROUTE, SHELL_ROUTE } from '../../relay-routes.js';
import type { RuntimeActivation } from './activation.js';
import type { RuntimeManager } from './manager.js';
import type { RuntimeSpec } from './source.js';
import { runtimeList, runtimeStatus } from './status.js';

const Params = Type.Object({ id: PluginIdSchema });

/** The plugin's current runtime spec; `LedgerNotFound` (404) when it declares no runtime. */
async function currentSpec(manager: RuntimeManager, id: string): Promise<RuntimeSpec> {
  await manager.specs.read();
  const spec = manager.specs.currentOf(id);
  if (!spec) throw new LedgerNotFound('Plugin runtime', id);
  return spec;
}

/**
 * Restarts the plugin's runtime: stops its processes and clears the failure circuit; a resident
 * starts again at once, also after the user stopped it. The restart route and the agent's
 * `plugin` tool (`PluginRuntimes.restart`) both run it.
 */
export async function restartRuntime(
  manager: RuntimeManager,
  activation: RuntimeActivation,
  id: string,
): Promise<PluginRuntimeStatus> {
  const spec = await currentSpec(manager, id);
  await manager.stop(spec.pluginId, 'restart');
  manager.reset(spec.pluginId);
  activation.resume(spec.pluginId);
  await activation.sync(spec.pluginId);
  return runtimeStatus(manager, spec);
}

/**
 * The runtime routes. Trusting is shell-only, like MCP launch approval: the shell shows its native
 * dialog with `GET /v1/admin/approvals/plugin-trust/:id` and answers `POST` with the hash it
 * showed, so the renderer can ask for trust (through the native bridge) but never grant it. The
 * renderer reads runtime status, restarts a runtime and withdraws trust, neither of which lets
 * more run. Writes under `/v1/plugins` already announce `extensions`; trust is announced here.
 */
export function registerRuntimeRoutes(
  app: FastifyInstance,
  manager: RuntimeManager,
  activation: RuntimeActivation,
): void {
  const specOf = (id: string) => currentSpec(manager, id);

  app.get('/v1/plugin-runtimes', RENDERER_ROUTE, async (): Promise<PluginRuntimeListResponse> =>
    runtimeList(manager),
  );

  app.get(
    '/v1/plugins/:id/runtime',
    RENDERER_ROUTE,
    async (request): Promise<PluginRuntimeStatus> =>
      runtimeStatus(manager, await specOf(parse(Params, request.params).id)),
  );

  /** Restarts the runtime (`restartRuntime`). */
  app.post('/v1/plugins/:id/runtime/restart', RENDERER_ROUTE, async (request) =>
    restartRuntime(manager, activation, parse(Params, request.params).id),
  );

  /**
   * Stops its processes now (C24): requests in flight fail `cancelled`, and the runtime starts
   * again on its next use; a resident stays stopped until Restart, a new revision, a grant change
   * or the next service start. The menu bar calls it as well as the plugin page.
   */
  app.post('/v1/plugins/:id/runtime/stop', RENDERER_ROUTE, async (request) => {
    const spec = await specOf(parse(Params, request.params).id);
    await activation.stop(spec);
    return runtimeStatus(manager, spec);
  });

  /** Withdraws trust: trusted processes stop, and the runtime runs sandboxed from now on. */
  app.delete('/v1/plugins/:id/runtime/trust', RENDERER_ROUTE, async (request) => {
    const spec = await specOf(parse(Params, request.params).id);
    await manager.trust.withdraw(spec.pluginId);
    await manager.enforceTrust(spec.pluginId);
    manager.reset(spec.pluginId);
    await activation.sync(spec.pluginId);
    return runtimeStatus(manager, spec);
  });

  app.get(
    '/v1/admin/approvals/plugin-trust/:id',
    SHELL_ROUTE,
    async (request): Promise<PluginTrustDetails> =>
      manager.trust.details(await specOf(parse(Params, request.params).id)),
  );

  /** After the user confirmed the native dialog: sandboxed processes restart trusted. */
  app.post('/v1/admin/approvals/plugin-trust', SHELL_ROUTE, async (request) => {
    const body = parse(PluginTrustRequestSchema, request.body);
    const spec = await specOf(body.pluginId);
    await manager.trust.trust(spec, body);
    await manager.stop(spec.pluginId, 'trust');
    manager.reset(spec.pluginId);
    await activation.sync(spec.pluginId);
    invalidateOffRoute(app, { type: 'invalidate', scope: 'extensions' });
    return runtimeStatus(manager, spec);
  });
}
