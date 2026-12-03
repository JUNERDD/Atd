/**
 * Who may reach a `/v1` route. The macOS shell relays renderer (WKWebView) requests only to
 * `renderer` routes; `shell` routes are reachable only by direct main-token clients (the Swift
 * shell and the CLI), never through the relay. Every `/v1` route declares one in its route
 * `config`; the relay receives the resulting manifest at runtime.
 */
export type RouteExposure = 'renderer' | 'shell';

/**
 * Who else may call a route besides main-token clients. `developer`: the plugin development token
 * (`atd plugin`) may too; it is refused on every other route. Independent of the exposure, so a
 * developer route stays a shell route the relay never forwards.
 */
export type RouteAccess = 'developer';

declare module 'fastify' {
  interface FastifyContextConfig {
    exposure?: RouteExposure;
    access?: RouteAccess;
  }
}
