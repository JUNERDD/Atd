import type { FastifyInstance } from 'fastify';
import { Type } from 'typebox';
import {
  errorMessage,
  parse,
  PluginDevCapabilitiesQuerySchema,
  PluginDevLogsQuerySchema,
  PluginDevProjectRequestSchema,
  PluginDevSlotsQuerySchema,
  PluginIdSchema,
  type PluginDevLogs,
  type PluginDevPushAnswer,
  type PluginDevReport,
  type PluginDevStatus,
  type PluginRuntimeStatus,
} from '@atd/agent-contracts';
import type { ModuleRegistry } from '../../capabilities/registry.js';
import { ConflictError } from '../../errors.js';
import { LedgerNotFound } from '../../ledger.js';
import { DEVELOPER_ROUTE } from '../../relay-routes.js';
import { diagnosticText, runtimeLogText } from '../authoring/diagnostics.js';
import { runtimeLogAfter } from '../authoring/logs.js';
import { capabilitiesAnswer, slotsAnswer } from '../authoring/queries.js';
import { pluginDetail } from '../detail.js';
import { developmentOf, isLocal, type LocalPlugin } from '../development-state.js';
import { PluginHost } from '../host.js';
import type { PluginRuntimes } from '../runtime/index.js';
import { pushProject, runInService, type PushDeps } from './push.js';

export interface DevApiDeps extends PushDeps {
  runtimes: PluginRuntimes;
  modules: ModuleRegistry;
}

const Params = Type.Object({ id: PluginIdSchema });

/** The `plugin` tool's query answers; an unknown slot or module is the request's problem (400). */
function query(answer: () => unknown): unknown {
  try {
    return answer();
  } catch (error) {
    throw new TypeError(`Invalid request: ${errorMessage(error)}`);
  }
}

/**
 * The developer routes `atd plugin` calls (agent-contracts `plugin-dev.ts`), all
 * `DEVELOPER_ROUTE`: shell-exposed and reachable with the plugin development token. `check`,
 * `build`, `slots` and `capabilities` concern no installed plugin. The routes on one answer 409
 * unless it was installed from a local folder, so they never reach agent-built, npm or git
 * plugins; while it is not installed, `status` answers `not-installed` and the others 404.
 */
export function registerDevApiRoutes(app: FastifyInstance, deps: DevApiDeps): void {
  const host = () => PluginHost.for(deps.dataDir, deps.log);

  /** The local plugin the route names; null while none of that id is installed. */
  const findLocal = async (request: { params: unknown }): Promise<LocalPlugin | null> => {
    const { id } = parse(Params, request.params);
    const plugin = (await (await host()).installer.list()).find((entry) => entry.id === id);
    if (!plugin) return null;
    if (!isLocal(plugin))
      throw new ConflictError(
        `The plugin "${id}" was not installed from a local folder; plugin development covers only those.`,
      );
    return plugin;
  };
  const localPlugin = async (request: { params: unknown }): Promise<LocalPlugin> => {
    const plugin = await findLocal(request);
    if (!plugin) throw new LedgerNotFound('Plugin', parse(Params, request.params).id);
    return plugin;
  };

  for (const command of ['check', 'build'] as const)
    app.post(
      `/v1/admin/plugin-dev/${command}`,
      DEVELOPER_ROUTE,
      async (request): Promise<PluginDevReport> => {
        const { project } = parse(PluginDevProjectRequestSchema, request.body);
        return runInService(command, project, deps.dataDir);
      },
    );

  app.post('/v1/admin/plugin-dev/push', DEVELOPER_ROUTE, async (request) => {
    const { project } = parse(PluginDevProjectRequestSchema, request.body);
    return pushProject(project, deps) satisfies Promise<PluginDevPushAnswer>;
  });

  app.get(
    '/v1/admin/plugin-dev/:id/status',
    DEVELOPER_ROUTE,
    async (request): Promise<PluginDevStatus> => {
      const installed = await findLocal(request);
      if (!installed)
        return {
          pluginId: parse(Params, request.params).id,
          installed: false,
          state: 'not-installed',
        };
      const pluginHost = await host();
      const view = await pluginHost.view();
      const detail = await pluginDetail(pluginHost, view, installed.id);
      const development = await developmentOf(deps.dataDir, installed);
      const runtime = detail.plugin.runtime ? await deps.runtimes.status(installed.id) : null;
      return {
        pluginId: installed.id,
        installed: true,
        state: 'installed',
        revision: installed.revision,
        enabled: detail.plugin.enabled,
        review: detail.plugin.review?.state ?? 'reviewed',
        development,
        ...(runtime ? { runtime } : {}),
        runtimeLog: runtimeLogText(deps.dataDir, installed.id),
        diagnostics: diagnosticText(detail).slice(0, 200),
      };
    },
  );

  app.get(
    '/v1/admin/plugin-dev/:id/logs',
    DEVELOPER_ROUTE,
    async (request): Promise<PluginDevLogs> => {
      const installed = await localPlugin(request);
      const { after } = parse(PluginDevLogsQuerySchema, request.query);
      const { lines, next } = runtimeLogAfter(deps.dataDir, installed.id, Number(after ?? 0));
      return {
        lines: lines.slice(-200).map(({ seq, at, revision, level, message }) => ({
          seq,
          at,
          revision,
          level,
          message,
        })),
        next,
      };
    },
  );

  app.post(
    '/v1/admin/plugin-dev/:id/reload',
    DEVELOPER_ROUTE,
    async (request): Promise<PluginRuntimeStatus> =>
      deps.runtimes.restart((await localPlugin(request)).id),
  );

  app.get('/v1/admin/plugin-dev/slots', DEVELOPER_ROUTE, async (request) => {
    const { slot } = parse(PluginDevSlotsQuerySchema, request.query);
    return query(() => slotsAnswer(slot));
  });

  app.get('/v1/admin/plugin-dev/capabilities', DEVELOPER_ROUTE, async (request) => {
    const { module } = parse(PluginDevCapabilitiesQuerySchema, request.query);
    return query(() => capabilitiesAnswer(deps.modules, module));
  });
}
