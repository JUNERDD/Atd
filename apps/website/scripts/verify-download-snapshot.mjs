// Compare the production HTML to the verified stable pointer after release or rollback.
// Offline rehearsals use the same check against the local prerender and mirror fixture.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  windowsArches,
  windowsDownload,
  windowsVersions,
} from '../src/content/windows-downloads.ts';

const { values } = parseArgs({
  options: {
    'site-dir': { type: 'string' },
    manifest: { type: 'string' },
  },
});
if (Boolean(values.manifest) !== Boolean(values['site-dir']))
  throw new Error('Supply both --site-dir and --manifest for an offline check.');
async function fetchPublic(url) {
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`Failed to read ${url}: HTTP ${response.status}`);
  return response.text();
}
const manifest = JSON.parse(
  values.manifest
    ? await readFile(values.manifest, 'utf8')
    : await fetchPublic('https://downloads.atd.best/latest.json'),
);
assert.ok(
  manifest.architectures?.arm64?.url && manifest.version === manifest.architectures.arm64.version,
  'Missing verified stable release metadata.',
);
const versions = windowsVersions(manifest, 'latest');
for (const arch of windowsArches) {
  if (Object.hasOwn(manifest.architectures, arch))
    assert.ok(versions[arch], 'Malformed release pointer for ' + arch);
}
for (const language of ['', 'zh']) {
  const html = values['site-dir']
    ? await readFile(join(values['site-dir'], language, 'index.html'), 'utf8')
    : await fetchPublic('https://atd.best/' + language);
  const title = /<title>([^<]+)<\/title>/.exec(html)?.[1];
  assert.ok(title?.includes('macOS'), 'Missing platform in home title.');
  assert.equal(
    title.includes('Windows'),
    Object.keys(versions).length > 0,
    'Stale platform in home title.',
  );
  const graphs = [
    ...html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([^<]+)<\/script>/g),
  ].map((m) => JSON.parse(m[1]));
  const app = graphs
    .flatMap((g) => g['@graph'] ?? [])
    .find((n) => n['@type']?.includes('SoftwareApplication'));
  assert.ok(Array.isArray(app?.downloadUrl), 'Missing SoftwareApplication download URLs.');
  const fallback = [...html.matchAll(/<noscript>([\s\S]*?)<\/noscript>/gi)]
    .map((m) => m[1])
    .join('\n');
  for (const arch of windowsArches) {
    const url = windowsDownload(arch, 'latest');
    const available = Boolean(versions[arch]);
    assert.equal(
      fallback.includes('href="' + url + '"'),
      available,
      'Stale noscript installer ' + arch,
    );
    assert.equal(app.downloadUrl.includes(url), available, 'Stale structured installer ' + arch);
  }
  console.log(
    `${language || 'en'}: ${title} · ${manifest.version} · Windows ${Object.keys(versions).join(', ') || 'unavailable'}`,
  );
}
