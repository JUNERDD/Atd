import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const entries = process.argv.length > 2 ? process.argv.slice(2) : ['index', 'console/worker'];
for (const entry of entries) {
  await build({
    absWorkingDir: fileURLToPath(new URL('.', import.meta.url)),
    bundle: true,
    entryPoints: [entry + '.mjs'],
    outfile: '.build/' + entry.split('/').at(-1) + '.js',
    format: 'esm',
    platform: 'browser',
    target: 'es2024',
    minify: true,
    external: ['cloudflare:*'],
  });
}
