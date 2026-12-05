import type { FastifyInstance } from 'fastify';
import {
  CapabilityConsentAnswerSchema,
  Identifier,
  needsConsent,
  parse,
  PluginConsentAllowRequestSchema,
  PluginConsentRevokeRequestSchema,
  PluginIdSchema,
  PluginResidentRequestSchema,
  type CapabilityPluginConsumer,
  type PluginConsentPendingResponse,
  type PluginConsentPresence,
  type PluginPermissionsOverview,
} from '@atd/agent-contracts';
import { Type } from 'typebox';
import type { CapabilityConsents, CapabilityPrompts } from '../capabilities/index.js';
import type { PluginNotices } from '../capabilities/modules/notifications.js';
import { ConsentPresence } from '../capabilities/prompts.js';
import { ConflictError } from '../errors.js';
import { invalidateOffRoute } from '../invalidate.js';
import { LedgerNotFound } from '../ledger.js';
import type { Logger } from '../logging.js';
import { RENDERER_ROUTE } from '../relay-routes.js';
import { moduleConsent, pluginPermissionsOverview } from './consent-overview.js';
import { localizedRequest, pluginText } from './consent-text.js';
import { findInstalled, findPlugin } from './detail.js';
import { PluginHost } from './host.js';
import { pluginTextLanguage } from './item-text.js';
import { isUnmigratedApp, pluginPermissionSource } from './permissions.js';

const Params = {
  plugin: Type.Object({ id: PluginIdSchema }),
  request: Type.Object({ requestId: Identifier }),
  client: Type.Object({ clientId: Identifier }),
};

/**
 * The consent UI's service side (plan T0.10, agent-contracts plugin-consent-ui.ts): the presence
 * leases that decide whether a plugin call may wait for a prompt (`CapabilityPrompts`, see
 * prompts.ts), and the renderer routes that show a plugin's permissions, record what the dialog
 * allowed, revoke a consent, set the resident grant (C12) and answer waiting requests. Every
 * consent change is announced as `pluginConsents` and narrows the `consentNeeded` notices to the
 * requests still waiting.
 */
export class PluginConsentUi implements CapabilityPrompts {
  private readonly presence = new ConsentPresence();

  constructor(
    private readonly dataDir: string,
    private readonly log: Logger,
    private readonly notices: Pick<PluginNotices, 'settleConsents'>,
  ) {}

  /**
   * A user app that has not migrated asks in the task panel, as before plugins: its waiting
   * requests are its `AppSummary.consents`, which every conversation shows until they are
   * answered or expire. Every plugin asks in a settings window that is open now.
   */
  canAsk(consumer: CapabilityPluginConsumer): boolean {
    return isUnmigratedApp(this.dataDir, consumer.pluginId) || this.presence.canAsk(consumer);
  }

  serve(app: FastifyInstance, consents: CapabilityConsents): void {
    const stop = consents.onChanged(() => {
      const waiting = new Map<string, string[]>();
      for (const request of consents.pending())
        waiting.set(request.pluginId, [...(waiting.get(request.pluginId) ?? []), request.module]);
      this.notices.settleConsents(waiting);
      invalidateOffRoute(app, { type: 'invalidate', scope: 'pluginConsents' });
    });
    app.addHook('onClose', async () => stop());
    const host = () => PluginHost.for(this.dataDir, this.log);
    const permissions = pluginPermissionSource(this.dataDir);
    const language = () => pluginTextLanguage(this.dataDir, this.log);
    const overview = async (id: string): Promise<PluginPermissionsOverview> => {
      const plugins = await host();
      const view = await plugins.view();
      const plugin = findPlugin(view, id);
      const installed = findInstalled(view, id);
      const permissionView = permissions.view(id);
      if (!permissionView) throw new LedgerNotFound('Plugin', id);
      return pluginPermissionsOverview({
        installed,
        plugin,
        view: permissionView,
        consents,
        language: await language(),
      });
    };

    app.get('/v1/plugins/:id/permissions', RENDERER_ROUTE, async (request) =>
      overview(parse(Params.plugin, request.params).id),
    );

    // What the consent dialog allowed: each module's whole current scope, as the dialog showed it.
    app.post('/v1/plugins/:id/consents', RENDERER_ROUTE, async (request) => {
      const { id } = parse(Params.plugin, request.params);
      const body = parse(PluginConsentAllowRequestSchema, request.body);
      const plugins = await host();
      const installed = findInstalled(await plugins.view(), id);
      const view = permissions.view(id);
      if (!view || view.permissionsHash !== body.permissionsHash)
        throw new ConflictError(`${id} changed since its permissions were shown.`);
      const allowed = body.modules.map((module) => {
        const now = moduleConsent(view, module);
        if (!now || !needsConsent(now.tier))
          throw new TypeError(`Invalid request: ${view.name} asks for no consent for ${module}.`);
        return { module, ...now };
      });
      if (body.resident && installed.plugin.atd?.runtime?.resident !== true)
        throw new TypeError(`Invalid request: ${view.name} does not ask to keep running.`);
      for (const { module, tier, scope } of allowed)
        await consents.decide({
          pluginId: id,
          module,
          decision: 'granted',
          tier,
          permissionsHash: view.permissionsHash,
          scope,
        });
      if (body.resident) await plugins.setResidentGrant(id, true);
      return overview(id);
    });

    app.post('/v1/plugins/:id/consents/revoke', RENDERER_ROUTE, async (request) => {
      const { id } = parse(Params.plugin, request.params);
      const { module, subject } = parse(PluginConsentRevokeRequestSchema, request.body);
      findInstalled(await (await host()).view(), id);
      await consents.revoke({
        pluginId: id,
        module,
        ...(subject === undefined ? {} : { subject }),
      });
      return overview(id);
    });

    app.put('/v1/plugins/:id/resident', RENDERER_ROUTE, async (request) => {
      const { id } = parse(Params.plugin, request.params);
      const { granted } = parse(PluginResidentRequestSchema, request.body);
      const plugins = await host();
      const installed = findInstalled(await plugins.view(), id);
      if (installed.plugin.atd?.runtime?.resident !== true)
        throw new TypeError(`Invalid request: ${id} does not ask to keep running.`);
      await plugins.setResidentGrant(id, granted);
      return overview(id);
    });

    app.get(
      '/v1/plugin-consents/pending',
      RENDERER_ROUTE,
      async (): Promise<PluginConsentPendingResponse> => {
        const [view, lang] = await Promise.all([(await host()).view(), language()]);
        const requests = consents.pending().flatMap((request) => {
          const installed = view.installed.find((entry) => entry.id === request.pluginId);
          if (!installed) return [];
          return [localizedRequest((value) => pluginText(installed, value, lang), request)];
        });
        return { requests };
      },
    );

    app.post('/v1/plugin-consents/requests/:requestId', RENDERER_ROUTE, async (request) => {
      const { requestId } = parse(Params.request, request.params);
      const { decision } = parse(CapabilityConsentAnswerSchema, request.body);
      if (!consents.pending().some((item) => item.id === requestId))
        throw new LedgerNotFound('Consent request', requestId);
      await consents.answer(requestId, decision);
      return { answered: true as const };
    });

    app.put(
      '/v1/plugin-consents/presence/:clientId',
      RENDERER_ROUTE,
      async (request): Promise<PluginConsentPresence> => ({
        ttlMs: this.presence.enter(parse(Params.client, request.params).clientId),
      }),
    );
    app.delete('/v1/plugin-consents/presence/:clientId', RENDERER_ROUTE, async (request) => {
      this.presence.leave(parse(Params.client, request.params).clientId);
      return { left: true as const };
    });
  }
}
