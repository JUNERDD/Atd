import { PLUGIN_SURFACE_API_ROUTE, PLUGIN_SURFACE_INVOKE_ROUTE } from '@atd/agent-contracts';

/**
 * Plugin writes that change nothing a plugin sync reads (the installed plugins, their state and
 * trust): view events, surface invokes and `api` calls, and file hand-offs only talk to a running
 * runtime or the capability broker, and previews only stage a bundle. Consumers that follow every
 * successful `/v1/plugins` write (runtimes, triggers) skip these, so a view or surface does not
 * re-read every plugin on each of its calls.
 */
export const PLUGIN_INTERACTION_ROUTES: ReadonlySet<string> = new Set([
  '/v1/plugins/preview',
  '/v1/plugins/prerequisites/check',
  '/v1/plugins/:id/update/preview',
  '/v1/plugins/:id/views/:view/events',
  '/v1/plugins/:id/triggers/:trigger/files',
  PLUGIN_SURFACE_INVOKE_ROUTE,
  PLUGIN_SURFACE_API_ROUTE,
]);

/** Whether a successful response to `method` on `route` may have changed a plugin. */
export function changesPlugins(method: string, route: string): boolean {
  if (method === 'GET' || PLUGIN_INTERACTION_ROUTES.has(route)) return false;
  return route === '/v1/plugins' || route.startsWith('/v1/plugins/');
}
