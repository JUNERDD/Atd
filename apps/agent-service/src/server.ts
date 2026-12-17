import websocketPlugin from '@fastify/websocket';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import {
  ATD_HOST_API_VERSION,
  ConfirmReplyRequestSchema,
  errorMessage,
  parse,
  PLUGIN_DEV_HOST_API_HEADER,
  PROTOCOL_VERSION,
  QueueMessageRequestSchema,
  STREAM_PROTOCOL,
  SubmitTaskRequestSchema,
  VoiceNavigationSchema,
  type ErrorCode,
} from '@atd/agent-contracts';
import { AuthError, authorizeRoute, hostAllowed, originAllowed } from './auth.js';
import type { AddonRegistry } from './addons/index.js';
import type { AutomationService } from './automations/routes.js';
import type { CapabilityLayer } from './capabilities/index.js';
import type { ShellHost } from './capabilities/shell-host.js';
import type { ComputerRuntime } from './computer/runtime.js';
import type { ServiceConfig } from './config.js';
import { ConfirmGone, type ConfirmStore } from './confirms.js';
import type { SyncProfile } from './development/plan.js';
import { registerDevelopmentRoutes } from './development/routes.js';
import { UpstreamError } from './errors.js';
import type { EventLog } from './event-log.js';
import type { FolderStore } from './folders/store.js';
import { announceInvalidation } from './invalidate.js';
import { Ledger, LedgerNotFound } from './ledger.js';
import type { Logger } from './logging.js';
import type { SystemProxy } from './network/system-proxy.js';
import { registerRelayRoutes, RENDERER_ROUTE, SHELL_ROUTE } from './relay-routes.js';
import { ResourceStore } from './resources.js';
import { ConflictError, DrainingError, type RunnerManager } from './runner-manager.js';
import { registerDomainRoutes } from './server-routes.js';
import type { SettingsStore } from './settings/store.js';
import { registerVoiceRoutes } from './voice/routes.js';
import { registerStream } from './stream-mount.js';

export interface ServerDeps {
  systemProxy: SystemProxy;
  config: ServiceConfig;
  ledger: Ledger;
  events: EventLog;
  confirms: ConfirmStore;
  /** The shell modules the shell's control stream declares, and the task calls they serve. */
  shellHost: ShellHost;
  /** The unified capability layer: registry, broker and plugin consents (plan T0). */
  capabilityLayer: CapabilityLayer;
  resources: ResourceStore;
  computer: ComputerRuntime;
  addons: AddonRegistry;
  manager: RunnerManager;
  settings: SettingsStore;
  folders: FolderStore;
  automations: AutomationService;
  log: Logger;
  startedAt: string;
  onShutdown: () => void;
  /** Enables local configuration imports only for the development CLI. */
  development?: SyncProfile | undefined;
}

/**
 * Fastify HTTP + WS service. Fastify owns transport; this module owns DTOs,
 * auth, idempotency plumbing, live skills/MCP mounts and the relay route manifest.
 */
export async function buildServer(deps: ServerDeps): Promise<FastifyInstance> {
  // No automatic HEAD routes: the route manifest lists exactly the routes declared here.
  const app = Fastify({ bodyLimit: 1024 * 1024, logger: false, exposeHeadRoutes: false });
  await app.register(websocketPlugin, {
    options: {
      // A computer observation carries its screenshot (up to 8 MiB, base64-encoded) in one frame.
      maxPayload: 12 * 1024 * 1024,
      // Clients offer `ai.v1` plus their credential; only `ai.v1` is ever selected and echoed.
      handleProtocols: (protocols) => (protocols.has(STREAM_PROTOCOL) ? STREAM_PROTOCOL : false),
    },
  });

  app.addContentTypeParser(
    'application/octet-stream',
    { parseAs: 'buffer' },
    (_request, body, done) => {
      done(null, body);
    },
  );

  app.addHook('onRequest', (request, _reply, done) => {
    if (!hostAllowed(request.headers.host, deps.config.host)) {
      done(new AuthError(403, 'Host not allowed.'));
      return;
    }
    if (!originAllowed(request.headers.origin)) {
      done(new AuthError(403, 'Origin not allowed.'));
      return;
    }
    done();
  });
  // Before any route: it classifies every route declared from here on.
  registerRelayRoutes(app, deps.config);

  app.addHook('preHandler', (request, _reply, done) => {
    try {
      authorizeRoute(request, { main: deps.config.token, pluginDev: deps.config.pluginDevToken });
      done();
    } catch (error) {
      done(error as Error);
    }
  });

  // `close()` ends only the keep-alive connections idle at that moment. A request still in
  // flight would leave its connection open for the 72 s keep-alive timeout and hold the
  // shutdown, so every response sent once closing began ends its connection.
  let closing = false;
  app.addHook('preClose', async () => {
    closing = true;
  });

  app.addHook('onSend', (request, reply, payload, done) => {
    reply.header('x-service-id', deps.config.serviceId);
    reply.header('x-protocol-version', PROTOCOL_VERSION);
    // `atd plugin` compares it with its own when either side has no build id.
    if (request.routeOptions.config.access === 'developer')
      reply.header(PLUGIN_DEV_HOST_API_HEADER, ATD_HOST_API_VERSION);
    if (closing) reply.header('connection', 'close');
    done(null, payload);
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof AuthError)
      return fail(
        reply,
        error.status,
        error.status === 401 ? 'unauthorized' : 'forbidden',
        error.message,
      );
    if (error instanceof LedgerNotFound) return fail(reply, 404, 'not_found', error.message);
    if (error instanceof ConfirmGone) return fail(reply, 410, 'gone', error.message);
    if (error instanceof ConflictError) return fail(reply, 409, error.code, error.message);
    if (error instanceof DrainingError) return fail(reply, 503, 'draining', error.message);
    if (error instanceof UpstreamError) return fail(reply, 502, 'upstream_failed', error.message);
    if (error instanceof TypeError) return fail(reply, 400, 'bad_request', error.message);
    const code = (error as { code?: string }).code;
    if (code === 'FST_ERR_CTP_BODY_TOO_LARGE')
      return fail(reply, 413, 'payload_too_large', 'The request body is too large.');
    if (code?.startsWith('FST_ERR_CTP_'))
      return fail(reply, 400, 'bad_request', 'The request body could not be parsed.');
    deps.log.warn('Request failed.', { error: errorMessage(error) });
    return fail(reply, 500, 'internal', 'The request could not be completed.');
  });

  app.setNotFoundHandler((_request, reply) => {
    fail(reply, 404, 'not_found', 'Unknown route.');
  });

  registerStream(app, deps);
  await registerVoiceRoutes(app, deps);
  if (deps.development) registerDevelopmentRoutes(app, deps, deps.development);

  app.get('/v1/status', RENDERER_ROUTE, async () => ({
    service: {
      serviceId: deps.config.serviceId,
      service: 'agent-service',
      protocolVersion: PROTOCOL_VERSION,
      epoch: deps.config.epoch,
      startedAt: deps.startedAt,
      endpoint: {
        host: deps.config.host,
        port: deps.config.port,
        url: `http://${deps.config.host}:${deps.config.port}`,
      },
    },
    draining: deps.manager.isDraining(),
    activeRuns: deps.manager.activeRunCount(),
    pendingConfirms: deps.confirms.pending().length,
    pendingCapabilities: deps.shellHost.pending().length,
  }));

  app.post('/v1/tasks', RENDERER_ROUTE, async (request) => {
    const body = parse(SubmitTaskRequestSchema, request.body);
    const accepted = await deps.manager.submit(body);
    // The message granted folders: the task's readable folders changed with it.
    if (body.input.folders?.length)
      announceInvalidation(request, { type: 'invalidate', scope: 'task', taskId: accepted.taskId });
    return accepted;
  });

  app.get<{ Params: { taskId: string } }>('/v1/tasks/:taskId', RENDERER_ROUTE, async (request) => ({
    task: deps.ledger.task(request.params.taskId),
  }));

  app.get<{ Params: { taskId: string } }>(
    '/v1/tasks/:taskId/summary',
    RENDERER_ROUTE,
    async (request) => ({
      summary: deps.manager.summary(request.params.taskId),
      epoch: deps.events.epoch,
      seq: deps.events.currentSeq,
    }),
  );

  app.get<{ Params: { taskId: string } }>(
    '/v1/tasks/:taskId/snapshot',
    RENDERER_ROUTE,
    async (request) => ({
      snapshot: await deps.manager.snapshot(request.params.taskId),
    }),
  );

  // childKey arrives URL-encoded and Fastify decodes it; only the task's `app-child` entries resolve it.
  app.get<{ Params: { taskId: string; childKey: string } }>(
    '/v1/tasks/:taskId/children/:childKey/transcript',
    RENDERER_ROUTE,
    async (request) => {
      const { taskId, childKey } = request.params;
      deps.ledger.task(taskId);
      if (!childKey || childKey.length > 512) throw new TypeError('Invalid child key.');
      const transcript = await deps.manager.childTranscript(taskId, childKey);
      if (!transcript) throw new LedgerNotFound('Child', childKey);
      return transcript;
    },
  );

  app.post<{ Params: { taskId: string; runId: string } }>(
    '/v1/tasks/:taskId/runs/:runId/cancel',
    RENDERER_ROUTE,
    async (request) => deps.manager.cancel(request.params.taskId, request.params.runId),
  );

  app.post<{ Params: { taskId: string; runId: string } }>(
    '/v1/tasks/:taskId/runs/:runId/next-steps/cancel',
    RENDERER_ROUTE,
    async (request) => {
      await deps.manager.stopNextSteps(request.params.taskId, request.params.runId);
      return { ok: true };
    },
  );

  app.post<{ Params: { taskId: string; runId: string } }>(
    '/v1/tasks/:taskId/runs/:runId/voice-navigation',
    RENDERER_ROUTE,
    async (request) => {
      const { taskId, runId } = request.params;
      const body = parse(VoiceNavigationSchema, request.body);
      return deps.manager.answerVoiceNavigation(taskId, runId, body);
    },
  );

  app.post('/v1/confirms', RENDERER_ROUTE, async (request) => {
    const body = parse(ConfirmReplyRequestSchema, request.body);
    const live = deps.confirms.pending().find((item) => item.id === body.requestId);
    if (!live) throw new ConfirmGone(body.requestId);
    const resolved = await deps.confirms.reply(body.requestId, body.revision, body.answer);
    return { request: live, resolved };
  });

  app.post<{ Params: { taskId: string } }>(
    '/v1/tasks/:taskId/queue',
    RENDERER_ROUTE,
    async (request) => {
      const body = parse(QueueMessageRequestSchema, request.body);
      await deps.manager.queue(request.params.taskId, body.text, body.mode, body.guard);
      return { ok: true };
    },
  );

  app.post('/v1/admin/shutdown', SHELL_ROUTE, async (_request, reply) => {
    void reply.send({ ok: true });
    setImmediate(() => deps.onShutdown());
  });

  registerDomainRoutes(app, deps);

  return app;
}

function fail(reply: FastifyReply, status: number, code: ErrorCode, message: string): FastifyReply {
  return reply.status(status).send({ error: { code, message } });
}
