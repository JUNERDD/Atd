import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { windowsVersions } from '../src/content/windows-downloads.ts';
import { parseDebugManifest } from '../src/pages/debug/manifest.ts';
import { downloadCopy, windowsCopy } from '../src/sections/download/copy.ts';

const website = fileURLToPath(new URL('../', import.meta.url));
const version = '0.13.0';
const origin = 'https://downloads.atd.best';
function stableFixture(windows) {
  const architectures = {};
  for (const arch of ['arm64', 'x64', ...(windows ? ['win-x64', 'win-arm64'] : [])]) {
    const suffix = arch.startsWith('win-') ? '-Setup.exe' : '.dmg';
    const name = 'Atd-' + version + '-' + arch + suffix;
    architectures[arch] = {
      version,
      sha256: createHash('sha256').update(name).digest('hex'),
      bytes: name.length,
      url: origin + '/releases/v' + version + '/' + name,
      latest: origin + '/latest/Atd-' + arch + suffix,
    };
  }
  const { version: v, sha256, bytes, url } = architectures.arm64;
  return { version: v, sha256, bytes, url, architectures };
}
test('only a versioned Windows installer from the right mirror and channel enables a download', () => {
  const data = stableFixture(true);
  assert.equal(Object.keys(windowsVersions(data, 'latest')).length, 2);
  data.architectures['win-x64'].latest = origin + '/latest/Atd-win-arm64-Setup.exe';
  assert.deepEqual(windowsVersions(data, 'latest'), { 'win-arm64': version });
  assert.deepEqual(windowsVersions(data, 'rc'), {});
});
test('diagnostic builds bind each Windows link to its revision, requirements and architecture', () => {
  const revision = 'a'.repeat(40);
  const version = '0.13.0-diag.1';
  const manifest = {
    schemaVersion: 1,
    channel: 'debug',
    version,
    buildVersion: '0.13.0diag.1',
    revision,
    profile: 'runtime',
    publishedAt: '2026-01-01T00:00:00Z',
    architectures: {},
  };
  for (const arch of ['win-x64', 'win-arm64']) {
    manifest.architectures[arch] = {
      url: `${origin}/debug/builds/${revision}/${version}/Atd-${version}-${arch}-Setup.exe`,
      sha256: 'a'.repeat(64),
      bytes: 120,
      minWindowsBuild: { windows10: 19044, windows11: 22621 },
    };
  }
  assert.equal(parseDebugManifest(manifest).downloads.length, 2);
  manifest.architectures['win-x64'].url = manifest.architectures['win-arm64'].url;
  assert.throws(() => parseDebugManifest(manifest));
});
test('platform switch keeps stable download spec slots across locales and RC-only Windows', () => {
  for (const lang of ['en', 'zh']) {
    const mac = downloadCopy[lang].specs;
    const winStable = windowsCopy[lang].specs({ processors: 'x64 · ARM64', version });
    const winRcOnly = windowsCopy[lang].specs({ processors: 'x64', version: undefined });
    for (const specs of [mac, winStable, winRcOnly]) {
      assert.deepEqual(
        specs.map((spec) => spec.id),
        ['requires', 'arch', 'latest', 'license'],
      );
      assert.deepEqual(
        specs.map((spec) => Boolean(spec.href)),
        [false, false, false, true],
      );
    }
    assert.equal(winStable.find((spec) => spec.id === 'latest')?.value, `v${version}`);
    assert.equal(winRcOnly.find((spec) => spec.id === 'latest')?.value, '');
  }
});
for (const windows of [true, false])
  test(
    'bilingual prerender from ' +
      (windows ? 'four-platform' : 'historical Mac-only') +
      ' release metadata',
    async (t) => {
      const cacheRoot = path.join(website, 'node_modules', '.cache');
      await mkdir(cacheRoot, { recursive: true });
      const tmp = await mkdtemp(path.join(cacheRoot, 'atd-site-fixture-'));
      t.after(() => rm(tmp, { recursive: true, force: true }));
      const file = path.join(tmp, 'latest.json');
      const buildDir = path.join(tmp, 'dist');
      const siteDir = path.join(buildDir, 'client');
      const fixture = stableFixture(windows);
      await writeFile(file, JSON.stringify(fixture));
      const router = path.join(website, 'node_modules', '@react-router', 'dev', 'bin.cjs');
      const result = spawnSync(process.execPath, [router, 'build'], {
        cwd: website,
        env: {
          ...process.env,
          ATD_WEBSITE_BUILD_DIR: buildDir,
          ATD_WEBSITE_DOWNLOAD_MANIFEST: file,
          VERCEL_ENV: '',
          VITE_ASSET_BASE_URL: '',
        },
        encoding: 'utf8',
        maxBuffer: 12 * 1024 ** 2,
      });
      assert.equal(result.status, 0, result.stderr + '\n' + result.stdout.slice(-4000));
      const verified = spawnSync(
        process.execPath,
        [
          path.join(website, 'scripts/verify-download-snapshot.mjs'),
          '--site-dir',
          siteDir,
          '--manifest',
          file,
        ],
        { encoding: 'utf8' },
      );
      assert.equal(verified.status, 0, verified.stderr);
      await writeFile(file, JSON.stringify(stableFixture(!windows)));
      const stale = spawnSync(
        process.execPath,
        [
          path.join(website, 'scripts/verify-download-snapshot.mjs'),
          '--site-dir',
          siteDir,
          '--manifest',
          file,
        ],
        { encoding: 'utf8' },
      );
      assert.notEqual(stale.status, 0, 'A stale static deployment must fail the promotion check.');
      assert.match(stale.stderr, /Stale/);
      for (const locale of ['', 'zh']) {
        const html = await readFile(path.join(siteDir, locale, 'index.html'), 'utf8');
        const graphs = [
          ...html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([^<]+)<\/script>/g),
        ].map((m) => JSON.parse(m[1]));
        const app = graphs
          .flatMap((g) => g['@graph'] ?? [])
          .find((n) => n['@type']?.includes('SoftwareApplication'));
        assert.ok(app);
        for (const entry of Object.values(fixture.architectures)) {
          assert.ok(
            html.includes('href="' + entry.latest + '"'),
            locale + ': missing installer anchor ' + entry.latest,
          );
          assert.ok(
            app.downloadUrl.includes(entry.latest),
            locale + ': missing structured download URL',
          );
        }
        assert.equal(
          html.includes('href="' + origin + '/latest/Atd-win-arm64-Setup.exe"'),
          windows,
        );
        assert.equal(app.downloadUrl.length, windows ? 4 : 2);
        const section = html.match(/<section[^>]*id="download"[\s\S]*?<\/section>/)?.[0];
        assert.ok(section, locale + ': missing download section');
        const keys = section.match(/<ul\b[^>]*class="download__keys"[^>]*>[\s\S]*?<\/ul>/)?.[0];
        assert.ok(keys, locale + ': missing download__keys list');
        assert.match(keys, /^<ul\b[^>]*data-reveal="rise"/);
        const ctas = [...keys.matchAll(/<a\b[^>]*download__cta[^>]*>/g)].map((m) => m[0]);
        assert.equal(ctas.length, 2, locale + ': expected two download CTA buttons');
        for (const cta of ctas) {
          assert.doesNotMatch(
            cta,
            /\bdata-reveal\b/,
            locale + ': swapped download CTA links must not carry data-reveal',
          );
        }
        assert.equal(
          [...section.matchAll(/class="download__spec"/g)].length,
          4,
          locale + ': expected four stable download spec rows',
        );
      }
      const cssFiles = (await readdir(path.join(siteDir, 'assets'))).filter((f) =>
        f.endsWith('.css'),
      );
      const css = (
        await Promise.all(cssFiles.map((f) => readFile(path.join(siteDir, 'assets', f), 'utf8')))
      ).join('\n');
      assert.match(
        css.replace(/\s+/g, ''),
        /\.download__spec\[hidden\]\{display:none;?\}/,
        'built CSS must hide empty download spec rows',
      );
    },
  );
