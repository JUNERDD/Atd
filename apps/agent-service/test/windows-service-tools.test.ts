import assert from 'node:assert/strict';
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { zipSync, strToU8 } from 'fflate';
import {
  AbsolutePathSchema,
  isShellAllowlisted,
  normalizeShellAllowlistEntry,
  parseAccelerator,
  selectionToolbarDoubleTap,
  suggestShellAllowlistEntry,
} from '@atd/agent-contracts';
import { Value } from 'typebox/value';
import { readDownloadMarks, writeDownloadMarks } from '../dist/computer/download-marks.js';
import { markDownloaded } from '../dist/computer/worker/quarantine.js';
import { zoneIdentifier } from '../dist/computer/zone-identifier.js';
import { scrubPersonalPaths } from '../dist/diagnostics/scrub-paths.js';
import { wrongArchitecture } from '../dist/diagnostics/windows-version-probe.js';
import { createFileLoader } from '../dist/file-loader/loader.js';
import { pathGlob } from '../dist/harness/search/glob.js';
import { ripgrepFiles } from '../dist/harness/search/ripgrep.js';
import { isRiskyEnvKey } from '../dist/mcp/launch-fingerprint.js';
import {
  ensureWindowsPrivateTempRoot,
  runWindowsRedirectedProcess,
} from '../dist/platform/windows-host-tool.js';
import { stripWindowsNamespace, validateWindowsPath } from '../dist/windows-path.js';
import { registerWpsSelection } from '../dist/wps-selection/registration.js';

test('the host wire accepts drive, UNC and POSIX absolute file paths', () => {
  for (const target of ['C:\\work\\a.txt', 'd:/app.exe', '\\\\server\\share\\app.exe', '/Apps/a'])
    assert.equal(Value.Check(AbsolutePathSchema, target), true, target);
  for (const target of ['C:note.txt', 'notes.txt', '\\\\server', '\\temp'])
    assert.equal(Value.Check(AbsolutePathSchema, target), false, target);
  assert.equal(stripWindowsNamespace('\\\\?\\UNC\\files\\share\\a'), '\\\\files\\share\\a');
  assert.equal(stripWindowsNamespace('\\\\?\\d:\\work\\a'), 'd:\\work\\a');
});

test('the Windows guard rejects reserved segments before path resolution', () => {
  for (const target of [
    'NUL.txt',
    'NUL .txt',
    'CLOCK$.txt',
    'COM0',
    'CONIN$',
    'sub/COM¹.log',
    'a.txt:other',
    'C:relative',
    'trailing.',
    'name ',
    'CON/../file',
    '\\\\.\\NUL',
  ])
    assert.throws(() => validateWindowsPath(target), /regular file path/, target);
  for (const target of ['C:/work/../note.txt', 'src\\a.ts', '\\\\host\\share\\file'])
    assert.doesNotThrow(() => validateWindowsPath(target));
});

test('PowerShell allowlisting preserves argument case and admits literal Windows paths', () => {
  const full = 'Git status src\\a.ts';
  assert.deepEqual(normalizeShellAllowlistEntry(full), { entry: full });
  assert.equal(isShellAllowlisted(['git status'], full, true), true);
  assert.equal(isShellAllowlisted(['git status'], full, false), false);
  assert.equal(isShellAllowlisted(['git Status'], full, true), false);
  for (const command of ['git ^x', 'git %TEMP%', '. local.ps1', 'git $(date)', 'git @args']) {
    assert.equal(isShellAllowlisted(['.', 'git'], command, true), false);
    assert.equal(suggestShellAllowlistEntry(command, true), null);
  }
});

test('Windows global shortcut capture accepts Control and keeps Command unavailable', () => {
  assert.equal(
    parseAccelerator('DoubleTap+Control', true, 'win32', { allowDoubleTap: true }),
    'DoubleTap+Control',
  );
  assert.throws(() =>
    parseAccelerator('DoubleTap+Command', true, 'win32', { allowDoubleTap: true }),
  );
  assert.equal(
    selectionToolbarDoubleTap({ activation: 'toggle', activationKeys: ['control'] }),
    'DoubleTap+Control',
  );
});

test('diagnostics redact both separators and bind Windows launch variables', () => {
  assert.equal(
    scrubPersonalPaths('Z:\\Users\\Sample Name\\App; e:/USERS/sample/file'),
    'Z:\\Users\\<user>\\App; e:/USERS/<user>/file',
  );
  assert.equal(wrongArchitecture('', 'ENOEXEC'), true);
  assert.equal(wrongArchitecture('', undefined, 193), true);
  for (const key of [
    'Pathext',
    'ComSpec',
    'SystemRoot',
    'Windir',
    'COR_PROFILER',
    'CORECLR_PROFILER',
    'DOTNET_STARTUP_HOOKS',
    'PSModulePath',
  ])
    assert.equal(isRiskyEnvKey(key), true, key);
});

test('Windows file loading extracts RTF unicode and zipped ODT through the loader worker', async () => {
  const loader = createFileLoader({ platform: 'win32' });
  const documents = [
    {
      name: 'text.rtf',
      bytes: Buffer.from('{\\rtf1\\ansi\\uc1 {\\fonttbl hidden}Hi \\u9731?\\par world}'),
      expected: /Hi ☃\nworld/,
    },
    {
      name: 'text.odt',
      bytes: zipSync({
        mimetype: strToU8('application/vnd.oasis.opendocument.text'),
        'content.xml': strToU8(
          '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:p>Hello <text:span>文</text:span></text:p></office:text></office:body></office:document-content>',
        ),
      }),
      expected: /Hello 文/,
    },
  ];
  for (const { name, bytes, expected } of documents) {
    const result = await loader.load({ name, bytes });
    assert.ok(result.kind === 'text' && result.content, JSON.stringify(result));
    assert.match(result.text, expected);
    assert.doesNotMatch(result.text, /hidden/);
  }
});

test('ripgrep emits normalized nested paths for service glob matching', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'atd-rg-fixture-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'src'));
  await writeFile(path.join(root, 'src', 'a.ts'), '');
  assert.deepEqual(await ripgrepFiles(root, { glob: pathGlob('src/*.ts'), limit: 5 }), [
    'src/a.ts',
  ]);
});

test('download zone records reject newline injection and preserve internet provenance', () => {
  assert.equal(
    zoneIdentifier('https://example.com/a', 'https://example.com/page'),
    '[ZoneTransfer]\r\nZoneId=3\r\nReferrerUrl=https://example.com/page\r\nHostUrl=https://example.com/a\r\n',
  );
  assert.equal(
    zoneIdentifier('https://example.com/\nZoneId=0', 'file:///page'),
    '[ZoneTransfer]\r\nZoneId=3\r\n',
  );
});

test('Windows host tool caches one verified private temp root, recreates on symlink/removal, and cleans sub-files', async (t) => {
  const [first, second] = await Promise.all([
    ensureWindowsPrivateTempRoot(),
    ensureWindowsPrivateTempRoot(),
  ]);
  assert.equal(first, second);
  const initialStat = await lstat(first);
  assert.equal(initialStat.isDirectory() && !initialStat.isSymbolicLink(), true);

  const result = await runWindowsRedirectedProcess(
    process.execPath,
    ['-e', 'process.stdout.write("redirected-ok")'],
    { timeoutMs: 5000, maxBuffer: 4096 },
  );
  assert.equal(result.stdout.toString('utf8'), 'redirected-ok');
  assert.deepEqual(await readdir(first), []);
  assert.equal(await ensureWindowsPrivateTempRoot(), first);

  const decoy = await mkdtemp(path.join(tmpdir(), 'atd-decoy-'));
  t.after(() => rm(decoy, { recursive: true, force: true }));
  await rm(first, { recursive: true, force: true });
  await symlink(decoy, first, 'dir');
  t.after(() => rm(first, { recursive: true, force: true }));

  const recreated = await ensureWindowsPrivateTempRoot();
  assert.notEqual(recreated, first);
  const recreatedStat = await lstat(recreated);
  assert.equal(recreatedStat.isDirectory() && !recreatedStat.isSymbolicLink(), true);
});

test(
  'cancelling the Windows shell terminates its foreground child',
  {
    skip: process.platform !== 'win32',
    timeout: 25_000,
  },
  async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), 'atd-shell-cancel-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    await writeFile(
      path.join(root, 'hold.mjs'),
      [
        "import {writeFileSync} from 'node:fs';",
        "writeFileSync('ready', String(process.pid));",
        'setTimeout(() => {}, 20_000);',
      ].join('\n'),
    );
    const { boundedExec } = await import('../dist/shell-tool.js');
    const controller = new AbortController();
    const quotedNode = process.execPath.replaceAll("'", "''");
    const execution = boundedExec("& '" + quotedNode + "' ./hold.mjs", root, {
      signal: controller.signal,
      timeout: 15,
      onData() {},
    });
    const stopped = assert.rejects(execution, /aborted/);
    try {
      let pid = 0;
      const deadline = performance.now() + 10_000;
      while (!pid && performance.now() < deadline) {
        pid = Number(await readFile(path.join(root, 'ready'), 'utf8').catch(() => ''));
        if (!pid) await delay(25);
      }
      assert.ok(pid, 'The foreground fixture must start.');
      controller.abort();
      await stopped;
      assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    } finally {
      controller.abort();
      await stopped;
    }
  },
);

test(
  'Windows WPS registration, MotW transfer and shell execution use temporary fixtures',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), 'atd-windows-tools-'));
    const old = process.env.APPDATA;
    t.after(async () => {
      if (old === undefined) delete process.env.APPDATA;
      else process.env.APPDATA = old;
      await rm(root, { recursive: true, force: true });
    });
    process.env.APPDATA = root;
    const data = path.join(root, 'data');
    const wps = path.join(root, 'kingsoft', 'wps');
    await mkdir(wps, { recursive: true });
    await registerWpsSelection(data, 'http://127.0.0.1:8123/fixture');
    const xml = path.join(wps, 'jsaddons', 'publish.xml');
    assert.match(await readFile(xml, 'utf8'), /AtdSelection-/);
    await registerWpsSelection(data, null);
    assert.doesNotMatch(await readFile(xml, 'utf8'), /AtdSelection-/);

    const file = path.join(root, 'source.txt');
    const copy = path.join(root, 'copy.txt');
    await writeFile(file, 'fixture');
    await markDownloaded(file, 'https://example.com/a', '');
    const marks = await readDownloadMarks(file);
    assert.ok(marks);
    await copyFile(file, copy);
    await writeDownloadMarks(copy, marks);
    assert.equal(
      await readFile(copy + ':Zone.Identifier', 'utf8'),
      zoneIdentifier('https://example.com/a', ''),
    );

    const { boundedExec } = await import('../dist/shell-tool.js');
    let output = '';
    const result = await boundedExec('Get-Content .\\source.txt', root, {
      onData: (b) => {
        output += b.toString();
      },
    });
    assert.equal(result.exitCode, 0);
    assert.match(output, /fixture/);
  },
);
