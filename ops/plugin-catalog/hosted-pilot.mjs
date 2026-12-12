import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { verifyServiceCatalog } from './service-pilot.mjs';

const { values } = parseArgs({ options: { snapshots: { type: 'string' } } });
assert(values.snapshots, 'Pass --snapshots with the verified pilot output directory.');
const snapshots = path.resolve(values.snapshots);
const publisher = fileURLToPath(new URL('./publish-r2-pilot.mjs', import.meta.url));
const run = promisify(execFile);

await verifyServiceCatalog({
  rootFile: path.join(snapshots, 'root.json'),
  url: 'https://plugins-pilot.atd.best/',
  mirrorUrl: 'https://atd-plugin-catalog-pilot.vercel.app/',
  versions: [['4.3.0'], ['4.3.1']],
  async setRelease(index) {
    const version = String(index + 1);
    const { stdout } = await run(process.execPath, [
      publisher,
      '--release',
      path.join(snapshots, 'releases', version),
    ]);
    process.stdout.write(stdout);
  },
});
