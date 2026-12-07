import { defineConfig } from 'vite';
import { windowsSurfaceAssets } from './src/windows-surfaces/build.js';
import tailwindcss from '@tailwindcss/vite';
import { componentInspector } from './plugins/component-inspector.js';
import { reactPlugin, workspaceResolve } from './vite.shared.js';

/**
 * The dev server port. `AI_RENDERER_PORT` moves it for an isolated run beside another dev server;
 * a Debug macOS shell then takes the same origin from `AI_RENDERER_DEV_ORIGIN`.
 */
const devPort = Number(process.env.AI_RENDERER_PORT ?? 5181);
if (!Number.isInteger(devPort) || devPort < 1 || devPort > 65535)
  throw new Error(`AI_RENDERER_PORT must be a TCP port, not ${process.env.AI_RENDERER_PORT}.`);

/**
 * The renderer the macOS shell hosts. Release builds embed `dist-native`; the Debug app loads the
 * dev server through its scheme handler, which also sends the page's CSP header for both.
 */
export default defineConfig(({ command }) => ({
  base: './',
  plugins: [
    ...(command === 'serve' ? [componentInspector()] : []),
    reactPlugin(),
    tailwindcss(),
    windowsSurfaceAssets(),
  ],
  resolve: workspaceResolve,
  server: {
    host: '127.0.0.1',
    port: devPort,
    strictPort: true,
    warmup: {
      // Warm only the panel's boot graph so cold dev startup does not contend with Settings modules.
      clientFiles: [
        './index.html',
        './src/main.tsx',
        './src/native-host/index.ts',
        './src/App.tsx',
        './src/components/composer.tsx',
      ],
    },
    // The macOS shell's page is `ai-app://renderer`, which names no port, so the Vite client must
    // be told where its HMR socket is; the page opens it directly (spike S4).
    hmr: { protocol: 'ws', host: '127.0.0.1', clientPort: devPort },
    watch: { ignored: ['**/.artifacts/**'] },
  },
  build: {
    // WebKit 18.0 (macOS 15.0) is the oldest engine the shell hosts. The target only lowers
    // syntax; built-in APIs are held to the same baseline by `lib` in `tsconfig.json`. WKWebView
    // still needs prefixes such as `-webkit-user-select`.
    target: 'safari18',
    outDir: 'dist-native',
  },
  // `CodeHighlightPool` starts its worker as an ES module (`{ type: 'module' }`), so the worker is
  // bundled as one too; that also keeps Shiki's WASM engine, which the pool never uses, in a lazy
  // chunk instead of inlined into the worker as the default IIFE format does.
  worker: { format: 'es' },
}));
