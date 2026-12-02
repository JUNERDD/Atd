/**
 * Plugin writes that change nothing a plugin sync reads (the installed plugins, their state and
 * trust): view events and file hand-offs only talk to a running runtime, and previews only stage
 * a bundle. Consumers that follow every successful `/v1/plugins` write (runtimes, triggers) skip
 * these, so a view does not re-read every plugin on each of its events.
 */
export const PLUGIN_INTERACTION_ROUTES: ReadonlySet<string> = new Set([
  '/v1/plugins/preview',
  '/v1/plugins/:id/update/preview',
  '/v1/plugins/:id/views/:view/events',
  '/v1/plugins/:id/triggers/:trigger/files',
]);

/** Whether a successful response to `method` on `route` may have changed a plugin. */
export function changesPlugins(method: string, route: string): boolean {
  if (method === 'GET' || PLUGIN_INTERACTION_ROUTES.has(route)) return false;
  return route === '/v1/plugins' || route.startsWith('/v1/plugins/');
}
