import { fileURLToPath } from 'node:url';
import { workspaceResolve } from '../../desktop/vite.shared.ts';

export default {
  root: fileURLToPath(new URL('../', import.meta.url)),
  resolve: workspaceResolve,
  test: {
    environment: 'jsdom',
    globals: true,
    include: [
      'test/drag-regions.spec.mjs',
      'test/panel-command-events.spec.mjs',
      'test/renderer-bridge.spec.mjs',
      'test/stream-client.spec.mjs',
    ],
  },
};
