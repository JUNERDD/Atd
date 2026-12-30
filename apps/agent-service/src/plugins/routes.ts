import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
  parse,
  PluginConfigRequestSchema,
  PluginEnabledRequestSchema,
  PluginIdSchema,
  PluginInstallRequestSchema,
  PluginItemKindSchema,
  PluginPrerequisitesCheckRequestSchema,
  PluginPreviewRequestSchema,
  PluginReviewAcceptRequestSchema,
  type PluginDetail,
  type PluginInstallPreview,
  type PluginListResponse,
} from '@atd/agent-contracts';
import { InvalidPluginError, PathEscapeError, type InstallPreview } from '@atd/plugin-kit';
import {
  FetchLimitError,
  PluginConfigError,
  PluginConflictError,
  PluginEngineError,
  PluginReviewConflictError,
  PluginStoreError,
} from '@atd/plugin-kit/node';
import { Type } from 'typebox';
import { AppOverlayStore } from '../apps/plugin/overlay-store.js';
import { ConflictError } from '../errors.js';
import { LedgerNotFound } from '../ledger.js';
import type { Logger } from '../logging.js';
import type { McpAuthority } from '../mcp/authority.js';
import { logMemoryEvents, MemoryAuthority } from '../memory/index.js';
import { readMarketplaceCatalog } from './catalog-cache.js';
import { localizedPreview } from './consent-text.js';
import { findInstalled, findPlugin, pluginDetail, toSummary } from './detail.js';
import { setDevCatalogEnabled } from './dev-catalog.js';
import { duplicateItem } from './duplicate.js';
import { canAutoEnablePreview } from './fast-path.js';
import { followPluginChange } from './follow-change.js';
import { PluginHost } from './host.js';
import { HOST_PLUGIN_IDS, RESERVED_PLUGIN_IDS } from './host-plugins.js';
import { pluginTextLanguage } from './item-text.js';
import { checkPluginPrerequisites } from './prerequisites.js';
import { collectRenderedSkills } from './rendered.js';
import { registerPluginSettingsRoutes } from './settings/routes.js';
import { registerPluginShortcutRoutes } from './shortcut-routes.js';
import { setItemEnabled, setPluginEnabled, type PluginActions } from './toggle.js';
import { RENDERER_ROUTE } from '../relay-routes.js';
import type { TelemetryService } from '../telemetry/index.js';

export interface PluginRouteContext {
  dataDir: string;
  agentDir: string;
  log: Logger;
  /** The lazily loaded MCP authority (server.ts); only Personal MCP switches and copies load it. */
  mcp: () => Promise<McpAuthority>;
  /** Enables local built website plugin catalog resolution for `--development` services. */
  development?: boolean | undefined;
  /** Optional opt-in telemetry engine for coarse plugin install source counts. */
  telemetry?: TelemetryService | undefined;
}

const ItemName = Type.String({ minLength: 1, maxLength: 256 });
const Params = {
  id: Type.Object({ id: PluginIdSchema }),
  item: Type.Object({ id: PluginIdSchema, kind: PluginItemKindSchema, name: ItemName }),
  preview: Type.Object({ previewId: Type.String({ pattern: '^[A-Za-z0-9-]{1,64}$' }) }),
};

/**
 * Installer failures as HTTP errors: a same-id plugin from another source, or a review accepted
 * for a revision or permissions that are no longer installed, is a conflict (409); a bundle,
 * path, limit or config value problem, or turning on a plugin whose engine range rejects this
 * host, is the request's (400), and so is any other failure while fetching or publishing a source
 * the request named (`sourceProblem`). A corrupt registry or state file stays a 500.
 */
export function translate(error: unknown, sourceProblem: string | null): never {
  if (error instanceof PluginConflictError || error instanceof PluginReviewConflictError)
    throw new ConflictError(error.message);
  if (error instanceof PluginEngineError) throw new TypeError(`Invalid request: ${error.message}`);
  if (!(error instanceof Error) || error instanceof PluginStoreError) throw error;
  if (
    error instanceof InvalidPluginError ||
    error instanceof PathEscapeError ||
    error instanceof FetchLimitError ||
    error instanceof PluginConfigError
  )
    throw new TypeError(`Invalid plugin: ${error.message}`);
  if (sourceProblem) throw new TypeError(`${sourceProblem}: ${error.message}`);
  throw error;
}

/**
 * A fetched preview, refused when the bundle claims a host plugin's id. A refused preview's id is
 * never handed out, so an install cannot reach it (installer.install is never called for it).
 */
export async function checkedPreview(
  preview: Promise<InstallPreview>,
): Promise<PluginInstallPreview> {
  const result = await preview.catch((error: unknown) =>
    translate(error, 'The plugin could not be fetched'),
  );
  const name = result.plugin.manifest.name;
  if (HOST_PLUGIN_IDS.includes(name))
    throw new TypeError(`Invalid plugin: "${name}" is the name of a built-in plugin.`);
  if (RESERVED_PLUGIN_IDS.includes(name))
    throw new TypeError(`Invalid plugin: "${name}" is a reserved plugin id.`);
  return result;
}

/**
 * `/v1/plugins` (agent-contracts plugins.ts). Every mutation reloads the MCP authority's and the
 * automations' plugin layers and announces a command-list change; install, update, configure and uninstall also
 * collect rendered skill bodies nothing references any more (plugins/rendered.ts); the
 * `extensions` invalidation comes from invalidate.ts, and memory switches also announce `memory`
 * there. Plugin switches, review acceptance, installs and removals go through the host, which
 * keeps authorization's view current and announces the lifecycle (plugins/host.ts).
 */
export function registerPluginRoutes(app: FastifyInstance, ctx: PluginRouteContext): void {
  if (ctx.development !== undefined) setDevCatalogEnabled(ctx.dataDir, ctx.development);
  const host = () => PluginHost.for(ctx.dataDir, ctx.log);
  // Start the host (and the one-time legacy migration) with the service, not on first use; the
  // service's stop awaits it (`PluginHost.closeFor`).
  void host().catch((error: unknown) =>
    ctx.log.warn('Plugins could not be prepared.', { error: String(error) }),
  );
  const actions = async (): Promise<PluginActions> => {
    const plugins = await host();
    return {
      host: plugins,
      view: await plugins.view(),
      memory: () => MemoryAuthority.authorityFor(ctx.agentDir, logMemoryEvents(ctx.log)),
      mcp: ctx.mcp,
    };
  };
  const changed = () => followPluginChange(ctx.dataDir);
  // A preview shows capability purposes in the UI language, as the plugin page does.
  const shown = async (preview: Promise<PluginInstallPreview>) =>
    localizedPreview(await preview, await pluginTextLanguage(ctx.dataDir, ctx.log));
  const detail = async (id: string): Promise<PluginDetail> => {
    const plugins = await host();
    return pluginDetail(plugins, await plugins.view(), id);
  };

  registerPluginShortcutRoutes(app, ctx.dataDir);
  registerPluginSettingsRoutes(app, { dataDir: ctx.dataDir, log: ctx.log, host, detail });

  app.get('/v1/plugins', RENDERER_ROUTE, async (): Promise<PluginListResponse> => {
    const view = await (await host()).view();
    const apps = await AppOverlayStore.for(ctx.dataDir, ctx.log);
    return { plugins: view.catalog.plugins.map((plugin) => toSummary(plugin, apps)) };
  });
  app.get('/v1/plugins/catalog', RENDERER_ROUTE, async () =>
    readMarketplaceCatalog({
      dataDir: ctx.dataDir,
      log: ctx.log,
      view: await (await host()).view(),
      mcp: ctx.mcp,
    }),
  );
  app.post('/v1/plugins/prerequisites/check', RENDERER_ROUTE, async (request) => {
    const { commands } = parse(PluginPrerequisitesCheckRequestSchema, request.body);
    return checkPluginPrerequisites(ctx.dataDir, commands);
  });
  app.get('/v1/plugins/:id', RENDERER_ROUTE, async (request) =>
    detail(parse(Params.id, request.params).id),
  );

  app.post('/v1/plugins/:id/enabled', RENDERER_ROUTE, async (request) => {
    const { id } = parse(Params.id, request.params);
    const { enabled } = parse(PluginEnabledRequestSchema, request.body);
    await setPluginEnabled(await actions(), id, enabled).catch((error: unknown) =>
      translate(error, null),
    );
    await changed();
    return detail(id);
  });
  app.post('/v1/plugins/:id/items/:kind/:name/enabled', RENDERER_ROUTE, async (request) => {
    const { id, kind, name } = parse(Params.item, request.params);
    const { enabled } = parse(PluginEnabledRequestSchema, request.body);
    // A user app's window is its app, which the plugin's own switch turns on and off (C38 §2).
    if (kind === 'surface' && (await AppOverlayStore.for(ctx.dataDir, ctx.log)).find(id))
      throw new ConflictError(`${id} is an app. Turn the app on or off instead of its window.`);
    await setItemEnabled(await actions(), id, kind, name, enabled);
    await changed();
    return detail(id);
  });
  app.put('/v1/plugins/:id/config', RENDERER_ROUTE, async (request) => {
    const { id } = parse(Params.id, request.params);
    const { values } = parse(PluginConfigRequestSchema, request.body);
    const { host: plugins, view } = await actions();
    const installed = findInstalled(view, id);
    await plugins.installer
      .setConfig(id, installed.plugin.userConfig, values)
      .catch((error: unknown) => translate(error, null));
    await changed();
    await collectRenderedSkills(plugins);
    return detail(id);
  });
  app.post('/v1/plugins/:id/items/:kind/:name/duplicate', RENDERER_ROUTE, async (request) => {
    const { id, kind, name } = parse(Params.item, request.params);
    const result = await duplicateItem(await actions(), id, kind, name);
    await changed();
    return result;
  });
  app.post('/v1/plugins/:id/review/accept', RENDERER_ROUTE, async (request) => {
    const { id } = parse(Params.id, request.params);
    const reviewed = parse(PluginReviewAcceptRequestSchema, request.body);
    const plugins = await host();
    findInstalled(await plugins.view(), id);
    await plugins.acceptReview(id, reviewed).catch((error: unknown) => translate(error, null));
    await changed();
    return detail(id);
  });

  // Only fetchable sources: an `agent` source is published by its task (PluginHost
  // `publishAgentPlugin`), never previewed from a request.
  app.post('/v1/plugins/preview', RENDERER_ROUTE, async (request) => {
    const { source } = parse(PluginPreviewRequestSchema, request.body);
    if (source.kind === 'local' && !path.isAbsolute(source.path))
      throw new TypeError('Invalid plugin source: a local folder must be an absolute path.');
    return shown(checkedPreview((await host()).installer.preview(source)));
  });
  // A preview made elsewhere (`atd plugin push`) whose review the shell asked Settings to show.
  // Not under `/v1/plugins/preview/`: that static segment would shadow `GET /v1/plugins/:id/*`
  // of a plugin named "preview".
  app.get('/v1/plugin-previews/:previewId', RENDERER_ROUTE, async (request) => {
    const { previewId } = parse(Params.preview, request.params);
    const preview = await (await host()).installer.readPreview(previewId);
    if (!preview) throw new LedgerNotFound('Plugin preview', previewId);
    return shown(checkedPreview(Promise.resolve(preview)));
  });
  app.post('/v1/plugins/:id/update/preview', RENDERER_ROUTE, async (request) => {
    const { id } = parse(Params.id, request.params);
    const plugins = await host();
    if (findInstalled(await plugins.view(), id).source.kind === 'agent')
      throw new TypeError(
        'Invalid request: a plugin an agent built is updated when its task publishes it again.',
      );
    return shown(checkedPreview(plugins.installer.previewUpdate(id)));
  });
  app.post('/v1/plugins/install', RENDERER_ROUTE, async (request) => {
    const observation = ctx.telemetry?.capture();
    const { previewId, enable } = parse(PluginInstallRequestSchema, request.body);
    const plugins = await host();
    if (enable === true) {
      const preview = await plugins.installer.readPreview(previewId);
      if (!preview || !canAutoEnablePreview(preview)) {
        throw new TypeError('Invalid request: this plugin cannot be auto-enabled during install.');
      }
    }
    const installed = await plugins.install(previewId).catch((error: unknown) => {
      observation?.observe('plugin_install', 'failed');
      return translate(error, 'The plugin could not be installed');
    });
    observation?.observe(
      'plugin_install',
      installed.source.kind === 'catalog' ? 'catalog' : 'custom',
    );
    if (enable === true) {
      await plugins
        .setPluginEnabled(installed.id, true)
        .catch((error: unknown) => translate(error, null));
    }
    await changed();
    await collectRenderedSkills(plugins);
    return detail(installed.id);
  });
  app.delete('/v1/plugins/:id', RENDERER_ROUTE, async (request) => {
    const observation = ctx.telemetry?.capture();
    const { id } = parse(Params.id, request.params);
    const plugins = await host();
    const view = await plugins.view();
    findPlugin(view, id);
    findInstalled(view, id);
    // A user app's plugin goes with its app (`DELETE /v1/apps/:id`), which also removes its
    // versions, data and backup; uninstalling the plugin alone would leave those behind.
    if ((await AppOverlayStore.for(ctx.dataDir, ctx.log)).find(id))
      throw new ConflictError(
        `${id} is an app. Delete the app instead, which also removes its versions and data.`,
      );
    try {
      await plugins.uninstall(id);
      observation?.observe('plugin_remove', 'completed');
    } catch (error) {
      observation?.observe('plugin_remove', 'failed');
      throw error;
    }
    await changed();
    await collectRenderedSkills(plugins);
    return { removed: true as const };
  });
}
