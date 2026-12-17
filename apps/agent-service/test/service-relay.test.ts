import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Type } from 'typebox';
import {
  ErrorEnvelopeSchema,
  Identifier,
  parse,
  PLUGIN_SURFACE_API_ROUTE,
  PLUGIN_SURFACE_DOCUMENT_ROUTE,
  PLUGIN_SURFACE_EVENTS_ROUTE,
  PLUGIN_SURFACE_HOST_ROUTE,
  RELAY_EPOCH_CURRENT_HEADER,
  RouteManifestResponseSchema,
} from '@atd/agent-contracts';
import { startTestService } from './service-harness.ts';

let harness: Awaited<ReturnType<typeof startTestService>>;
before(async () => {
  harness = await startTestService();
});
after(() => harness.stop());

function call(...args: Parameters<typeof harness.call>) {
  return harness.call(...args);
}

async function errorCode(response: Response): Promise<string> {
  return parse(ErrorEnvelopeSchema, await response.json()).error.code;
}

/**
 * MCP routes the renderer never calls (G1b): direct server operations stay with main-token
 * clients, so script in the renderer cannot call tools, read resources or drive connections.
 */
const SHELL_MCP_PATHS = new Set(
  [
    'snapshot',
    'disconnect',
    'reconnect',
    'revoke',
    'refresh',
    'tools/list',
    'tools/call',
    'resources/list',
    'resources/templates',
    'resources/read',
    'prompts/list',
    'prompts/get',
  ].map((name) => `/v1/mcp/${name}`),
);

/**
 * User-app routes the shell serves to app windows and the widget extension (DECISIONS "Service
 * routes"): an app page must never reach another app's backend or the renderer's routes.
 */
const SHELL_APP_PATHS = new Set([
  '/v1/apps/:appId/runtime',
  '/v1/apps/:appId/api/:name',
  '/v1/apps/:appId/events',
  '/v1/apps/:appId/diagnostics',
  '/v1/widgets/instances',
  '/v1/widgets/snapshots',
]);

/**
 * Automation, task and plugin notices: the shell pulls and acknowledges them once for all windows,
 * so a page cannot swallow a notification before it is posted. Only the shell reports how long
 * the Mac has been idle, so a page cannot make idle triggers fire.
 */
const SHELL_AUTOMATION_PATHS = new Set([
  '/v1/automation-notices',
  '/v1/automation-notices/ack',
  '/v1/task-notices',
  '/v1/task-notices/ack',
  '/v1/plugin-notices',
  '/v1/plugin-notices/ack',
  '/v1/system-activity',
]);

/**
 * Plugin surfaces (C36): only the shell fetches an embedded surface's document, for the view origin
 * it serves, and hosts standalone surfaces (their host description, `api` calls and events).
 */
const SHELL_SURFACE_PATHS = new Set([
  PLUGIN_SURFACE_DOCUMENT_ROUTE,
  PLUGIN_SURFACE_HOST_ROUTE,
  PLUGIN_SURFACE_API_ROUTE,
  PLUGIN_SURFACE_EVENTS_ROUTE,
]);

/** The routes only direct main-token clients may call (the relay refuses them). */
function isShellPath(pathPattern: string): boolean {
  return (
    pathPattern.startsWith('/v1/admin/') ||
    SHELL_APP_PATHS.has(pathPattern) ||
    SHELL_MCP_PATHS.has(pathPattern) ||
    SHELL_AUTOMATION_PATHS.has(pathPattern) ||
    SHELL_SURFACE_PATHS.has(pathPattern) ||
    pathPattern === '/v1/resources/import' ||
    pathPattern === '/v1/folders/register' ||
    pathPattern === '/v1/computer/bindings' ||
    pathPattern === '/v1/computer/chrome-sites' ||
    pathPattern === '/v1/integrations/wps-selection' ||
    pathPattern === '/v1/tasks/:taskId/views/:callId' ||
    pathPattern === '/v1/tasks/:taskId/views/:callId/widget' ||
    pathPattern === '/v1/voice/resolve' ||
    pathPattern === '/v1/voice/correct' ||
    pathPattern === '/v1/voice/consents' ||
    pathPattern === '/v1/voice/stream' ||
    pathPattern === '/v1/stream'
  );
}

test('the route manifest classifies every route the service serves', async () => {
  const response = await call('/v1/admin/routes');
  assert.equal(response.status, 200);
  const manifest = parse(RouteManifestResponseSchema, await response.json());
  assert.equal(manifest.epoch, harness.config.epoch);
  const keys = manifest.routes.map((route) => `${route.method} ${route.pathPattern}`);
  assert.equal(new Set(keys).size, keys.length, 'each route appears once');
  assert.ok(manifest.routes.length > 90, `only ${manifest.routes.length} routes listed`);
  for (const key of [
    'GET /v1/admin/routes',
    'POST /v1/admin/shutdown',
    'GET /v1/stream',
    'GET /v1/voice/stream',
    'POST /v1/voice/resolve',
    'POST /v1/voice/consents',
    'POST /v1/voice/correct',
    'GET /v1/voice/connections',
    'GET /v1/voice/vocabulary',
    'PUT /v1/mcp/servers/:serverId',
    'POST /v1/mcp/servers/:serverId/enabled',
    'DELETE /v1/mcp/servers/:serverId',
    'GET /v1/mcp/servers/:serverId/tools',
    'POST /v1/mcp/logout',
    // Launch approvals: granting is shell-only, withdrawing and the notice are the renderer's.
    'GET /v1/admin/approvals/mcp/:serverId',
    'POST /v1/admin/approvals/mcp',
    'DELETE /v1/mcp/servers/:serverId/approval',
    'POST /v1/mcp/approvals/notice/dismiss',
    // Folder grants: only the shell turns a path into a folder; the page lists and revokes them.
    'POST /v1/folders/register',
    'GET /v1/tasks/:taskId/folders',
    'DELETE /v1/tasks/:taskId/folders/:folderId',
    // Automations: the page manages them; only the shell pulls and acknowledges their notices.
    'GET /v1/automations',
    'POST /v1/automations',
    'POST /v1/automations/from-recording',
    'POST /v1/automations/preview',
    'GET /v1/automations/:id',
    'PUT /v1/automations/:id',
    'PATCH /v1/automations/:id',
    'DELETE /v1/automations/:id',
    'POST /v1/automations/:id/run',
    'GET /v1/automations/:id/runs',
    'POST /v1/automation-runs/read',
    'PATCH /v1/automation-settings',
    'GET /v1/automation-notices',
    'POST /v1/automation-notices/ack',
    // Computer authorization: only the shell grants; the page starts trials and resolves holds.
    'GET /v1/admin/approvals/automation-computer/:id',
    'POST /v1/admin/approvals/automation-computer',
    'POST /v1/automations/:id/computer-trial',
    'POST /v1/automations/:id/computer-hold/resolve',
    'POST /v1/system-activity',
    'GET /v1/task-notices',
    'POST /v1/task-notices/ack',
    // Computer use: only the shell writes a target's content, including a site the person allowed
    // in Atd for Chrome; the page reads, deletes and stops.
    'GET /v1/computer',
    'GET /v1/computer/progress',
    'POST /v1/computer/bindings',
    'POST /v1/computer/chrome-sites',
    'DELETE /v1/computer/bindings/:id',
    'GET /v1/computer/facts/unresolved',
    'POST /v1/computer/facts/resolve',
    'POST /v1/computer/stop-all',
    // Add-ons: the page manages them; the shell reads the same list with its main token.
    'GET /v1/addons',
    'POST /v1/addons/:id/install',
    'POST /v1/addons/:id/cancel',
    'DELETE /v1/addons/:id',
    // Generative views: only the shell fetches a view's window and widget documents, for the view
    // origin it serves.
    'GET /v1/tasks/:taskId/views/:callId',
    'GET /v1/tasks/:taskId/views/:callId/widget',
    `GET ${PLUGIN_SURFACE_DOCUMENT_ROUTE}`,
    `GET ${PLUGIN_SURFACE_HOST_ROUTE}`,
    `POST ${PLUGIN_SURFACE_API_ROUTE}`,
    `GET ${PLUGIN_SURFACE_EVENTS_ROUTE}`,
    ...[...SHELL_MCP_PATHS].map((pathPattern) =>
      pathPattern === '/v1/mcp/snapshot' ? `GET ${pathPattern}` : `POST ${pathPattern}`,
    ),
  ])
    assert.ok(keys.includes(key), `${key} is missing`);
  // MCP servers are edited one at a time; no route replaces the catalog with client records.
  assert.ok(!keys.includes('POST /v1/mcp/configure'), 'POST /v1/mcp/configure is gone');
  // One withdraw route serves both layers; the plugin route that approved from the renderer is gone.
  assert.ok(!keys.some((key) => key.endsWith('/servers/:name/approval')), 'no plugin approval');
  for (const route of manifest.routes)
    assert.equal(
      route.exposure,
      isShellPath(route.pathPattern) ? 'shell' : 'renderer',
      `${route.method} ${route.pathPattern}`,
    );
});

test('the manifest route answers only the main token', async () => {
  assert.equal((await call('/v1/admin/routes', { anonymous: true })).status, 401);
});

test('the relay epoch precondition', async () => {
  const current = String(harness.config.epoch);
  assert.equal((await call('/v1/status')).status, 200, 'absent header: no check');
  assert.equal((await call('/v1/status', { epoch: current })).status, 200, 'same epoch');

  const stale = await call('/v1/status', { epoch: String(harness.config.epoch + 1) });
  assert.equal(stale.status, 409);
  assert.equal(stale.headers.get(RELAY_EPOCH_CURRENT_HEADER), current);
  assert.equal(await errorCode(stale), 'epoch_mismatch');

  // Refused before the body is validated or the handler runs, so a relay may replay the POST.
  const post = await call('/v1/tasks', { method: 'POST', body: '{}', epoch: '0' });
  assert.equal(post.status, 409);
  assert.equal(post.headers.get(RELAY_EPOCH_CURRENT_HEADER), current);

  const anonymous = await call('/v1/status', { epoch: '0', anonymous: true });
  assert.equal(anonymous.status, 401, 'no epoch answer without the token');
  assert.equal(anonymous.headers.get(RELAY_EPOCH_CURRENT_HEADER), null);

  for (const malformed of ['abc', '01', '-1', '1.0', '1e3', '1, 2']) {
    const response = await call('/v1/status', { epoch: malformed });
    assert.equal(response.status, 400, `malformed ${JSON.stringify(malformed)}`);
    assert.equal(response.headers.get(RELAY_EPOCH_CURRENT_HEADER), null);
  }
});

test('a business 409 never carries the relay epoch header', async () => {
  const created = await call('/v1/providers', {
    method: 'POST',
    body: JSON.stringify({
      provider: 'openai',
      name: 'Conflict fixture',
      baseUrl: '',
      authType: 'api_key',
      defaultModel: '',
      options: {},
      customModels: [],
      credential: null,
    }),
  });
  assert.equal(created.status, 200);
  const { connection } = parse(
    Type.Object({ connection: Type.Object({ connectionId: Identifier }) }),
    await created.json(),
  );
  for (const epoch of [undefined, String(harness.config.epoch)]) {
    const conflict = await call(`/v1/providers/${connection.connectionId}/disconnect`, {
      method: 'POST',
      body: JSON.stringify({ expectedRevision: 99 }),
      epoch,
    });
    assert.equal(conflict.status, 409);
    assert.equal(await errorCode(conflict), 'conflict');
    assert.equal(conflict.headers.get(RELAY_EPOCH_CURRENT_HEADER), null);
  }
});
