import { fileURLToPath } from 'node:url';
import { build, type Plugin } from 'vite';

/** One fixed script for the isolated WebView. No chunk loader or renderer Bridge is needed. */
export function windowsSurfaceAssets(): Plugin {
  return {
    name: 'atd-windows-surface-assets',
    apply: 'build',
    async closeBundle() {
      await build({
        configFile: false,
        publicDir: false,
        define: { 'process.env.NODE_ENV': '"production"' },
        build: {
          outDir: 'dist-native/windows-surfaces',
          emptyOutDir: true,
          lib: {
            entry: fileURLToPath(new URL('./markdown.tsx', import.meta.url)),
            formats: ['iife'],
            name: 'AtdSurfaceMarkdown',
            fileName: () => 'markdown.js',
          },
          rolldownOptions: { output: { codeSplitting: false } },
        },
      });
    },
  };
}
