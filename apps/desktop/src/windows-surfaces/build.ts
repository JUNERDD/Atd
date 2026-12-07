import { fileURLToPath } from 'node:url';
import { build, type Plugin } from 'vite';

interface SurfaceBundle {
  readonly entry: string;
  readonly name: string;
  readonly fileName: string;
  readonly emptyOutDir: boolean;
}

const SURFACE_BUNDLES: readonly SurfaceBundle[] = [
  {
    entry: './markdown.tsx',
    name: 'AtdSurfaceMarkdown',
    fileName: 'markdown.js',
    emptyOutDir: true,
  },
  {
    entry: './surface.ts',
    name: 'AtdSurfaceRuntime',
    fileName: 'surface.js',
    emptyOutDir: false,
  },
];

/** Self-contained IIFE scripts for the isolated WebView. No chunk loader or renderer Bridge is needed. */
export function windowsSurfaceAssets(): Plugin {
  return {
    name: 'atd-windows-surface-assets',
    apply: 'build',
    async closeBundle() {
      for (const bundle of SURFACE_BUNDLES) {
        await build({
          configFile: false,
          publicDir: false,
          define: { 'process.env.NODE_ENV': '"production"' },
          build: {
            outDir: 'dist-native/windows-surfaces',
            emptyOutDir: bundle.emptyOutDir,
            lib: {
              entry: fileURLToPath(new URL(bundle.entry, import.meta.url)),
              formats: ['iife'],
              name: bundle.name,
              fileName: () => bundle.fileName,
            },
            rolldownOptions: { output: { codeSplitting: false } },
          },
        });
      }
    },
  };
}
