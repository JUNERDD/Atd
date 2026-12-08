import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { auditTree } from '../dist/node/deps/audit.js';
import { DependencyFailure } from '../dist/node/deps/errors.js';

async function expectNativeCodeRejected(root, pkgName, relFile, contents) {
  const tree = await mkdtemp(path.join(root, 'tree-'));
  const target = path.join(tree, 'node_modules', pkgName, ...relFile.split('/'));
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, contents);
  await assert.rejects(
    auditTree(tree),
    (error) => {
      assert.ok(error instanceof DependencyFailure);
      assert.equal(error.errors.length, 1);
      assert.equal(error.errors[0].code, 'dependency_native_code');
      assert.match(error.errors[0].message, new RegExp(pkgName.replace('/', '\\/')));
      return true;
    },
    `${pkgName}/${relFile}`,
  );
}

test('auditTree rejects Windows PE binaries, DLL/EXE/NODE extensions, and Mach-O images while allowing pure JS and CSS', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'atd-deps-audit-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const clean = path.join(root, 'clean');
  await mkdir(path.join(clean, 'node_modules', 'pure-pkg'), { recursive: true });
  await writeFile(path.join(clean, 'node_modules', 'pure-pkg', 'index.js'), 'export const x = 1;');
  await writeFile(path.join(clean, 'node_modules', 'pure-pkg', 'styles.CSS'), 'MZ { color: red; }');
  const summary = await auditTree(clean);
  assert.equal(summary.files, 2);

  await expectNativeCodeRejected(
    root,
    'win-pe-header',
    'vendor/helper.bin',
    Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]),
  );
  await expectNativeCodeRejected(root, 'win-dll', 'prebuilds/win32-x64/ffi.DLL', 'placeholder');
  await expectNativeCodeRejected(root, '@scope/win-exe', 'bin/tool.ExE', 'placeholder');
  await expectNativeCodeRejected(root, 'addon-pkg', 'build/Release/binding.node', 'placeholder');
  await expectNativeCodeRejected(
    root,
    'mach-o-pkg',
    'bin/darwin-arm64',
    Buffer.from([0xcf, 0xfa, 0xed, 0xfe]),
  );
});
