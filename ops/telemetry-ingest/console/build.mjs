import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { catalog } from './catalog.mjs';

const here = import.meta.dirname;
const target = resolve(here, '../.build');
const shared = { absWorkingDir: here, bundle: true, write: false, minify: true, target: 'es2022' };

const [bundle, sheet, html] = await Promise.all([
  build({
    ...shared,
    entryPoints: ['app.mjs'],
    metafile: true,
    plugins: [
      {
        name: 'atd-catalog',
        setup(builder) {
          builder.onResolve({ filter: /^atd:catalog$/ }, () => ({
            path: 'catalog',
            namespace: 'atd',
          }));
          builder.onLoad({ filter: /.*/, namespace: 'atd' }, () => ({
            contents: JSON.stringify(catalog()),
            loader: 'json',
          }));
        },
      },
    ],
  }),
  build({ ...shared, entryPoints: ['dashboard.css'] }),
  readFile(resolve(here, 'index.html'), 'utf8'),
]);

// Include the ISC notices for D3 and the modules that survived tree shaking.
const roots = new Set([dirname(dirname(fileURLToPath(import.meta.resolve('d3'))))]);
for (const out of Object.values(bundle.metafile.outputs)) {
  for (const [input, { bytesInOutput }] of Object.entries(out.inputs)) {
    if (!bytesInOutput) continue;
    const match = resolve(here, input).match(/^(.+\/node_modules\/[^/]+)\//);
    if (match) roots.add(match[1]);
  }
}
const notices = await Promise.all(
  [...roots].map((path) => readFile(resolve(path, 'LICENSE'), 'utf8')),
);
const js = '/*!\n' + [...new Set(notices)].join('\n') + '*/\n' + bundle.outputFiles[0].text;
const css = sheet.outputFiles[0].text;
const moduleText = Object.entries({ html, js, css })
  .map(([key, value]) => 'export const ' + key + ' = ' + JSON.stringify(value) + ';\n')
  .join('');
await mkdir(target, { recursive: true });
await writeFile(resolve(target, 'ui.mjs'), moduleText);
