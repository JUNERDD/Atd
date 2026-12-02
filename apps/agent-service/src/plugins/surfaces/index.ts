import type { FastifyInstance } from 'fastify';
import type { CapabilityLayer } from '../../capabilities/index.js';
import { invalidateOffRoute } from '../../invalidate.js';
import type { Logger } from '../../logging.js';
import type { PluginRuntimes } from '../runtime/index.js';
import { SurfaceChannels } from './channels.js';
import { SurfaceDocuments } from './documents.js';
import { registerEmbeddedRoutes } from './embedded-routes.js';
import { registerStandaloneRoutes } from './standalone-routes.js';
import { uiModule } from './ui-open.js';

export interface SurfaceServiceDeps {
  dataDir: string;
  log: Logger;
  capabilities: Pick<CapabilityLayer, 'modules' | 'broker'>;
  runtimes: PluginRuntimes;
}

/**
 * Plugin surfaces on the built server (plan T6, C36 and C37): the embedded routes (R1–R4), the
 * standalone routes (R5–R7) and the `ui` module's host (`ui.open`). What they start, channel
 * following, event streams and the module's registration, ends when the server closes.
 */
export function serveSurfaces(app: FastifyInstance, deps: SurfaceServiceDeps): void {
  const { modules, broker } = deps.capabilities;
  const channels = new SurfaceChannels(
    deps.runtimes,
    (pluginId, channel) =>
      invalidateOffRoute(app, { type: 'invalidate', scope: 'pluginSurfaces', pluginId, channel }),
    deps.log,
  );
  registerEmbeddedRoutes(app, {
    dataDir: deps.dataDir,
    log: deps.log,
    broker,
    runtimes: deps.runtimes,
    documents: new SurfaceDocuments(),
    channels,
  });
  const streams = registerStandaloneRoutes(app, deps);
  const ui = modules.register(
    'ui',
    uiModule({
      dataDir: deps.dataDir,
      log: deps.log,
      announce: (frame) => invalidateOffRoute(app, frame),
    }),
    'service',
  );
  app.addHook('onClose', async () => {
    ui.close();
    channels.close();
    for (const end of streams) end();
  });
}
