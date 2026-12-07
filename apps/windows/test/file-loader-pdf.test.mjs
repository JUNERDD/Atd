import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../../', import.meta.url));

/** Two vector pages of different shapes; include a real xref so the OS PDF decoder reads both. */
function pdf() {
  const bodies = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
  ];
  for (const [w, h, stream] of [
    [120, 200, 5],
    [200, 120, 6],
  ])
    bodies.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << >> /Contents ${stream} 0 R >>`,
    );
  for (const color of ['1 0 0', '0 0 1']) {
    const ops = color + ' rg 10 10 60 80 re f\n';
    bodies.push(`<< /Length ${ops.length} >>\nstream\n${ops}endstream`);
  }
  let text = '%PDF-1.4\n';
  const offsets = [];
  for (const [index, body] of bodies.entries()) {
    offsets.push(text.length);
    text += index + 1 + ' 0 obj\n' + body + '\nendobj\n';
  }
  const xref = text.length;
  return (
    text +
    'xref\n0 7\n0000000000 65535 f \n' +
    offsets.map((n) => String(n).padStart(10, '0') + ' 00000 n \n').join('') +
    'trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n' +
    xref +
    '\n%%EOF\n'
  );
}

test(
  'file-loader script renders real Windows PDF pages and preserves existing files',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'atd-pdf-pages-'));
    t.after(() => rm(tmp, { recursive: true, force: true, maxRetries: 5 }));
    const node = path.join(tmp, 'resources/node/node.exe');
    await mkdir(path.dirname(node), { recursive: true });
    await copyFile(process.execPath, node);
    const target = path.resolve(
      repo,
      process.env.CARGO_TARGET_DIR ?? 'target',
      process.env.CARGO_BUILD_TARGET ?? '',
      'debug',
      'atd-sandbox-helper.exe',
    );
    await copyFile(target, path.join(tmp, 'atd-sandbox-helper.exe'));
    const source = path.join(tmp, 'attachment');
    await writeFile(source, pdf());
    const dest = path.join(tmp, 'rendered pages');
    const args = [
      path.join(repo, 'apps/agent-service/product-skills/file-loader/scripts/pdf-pages.js'),
      source,
      dest,
    ];
    const run = (...range) =>
      spawnSync(node, [...args, ...range], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
    const good = run();
    assert.equal(good.status, 0, good.stderr);
    for (const page of [1, 2]) {
      const file = path.join(dest, `page-${page}.png`);
      assert.ok(good.stdout.includes(file));
      const bytes = await readFile(file);
      assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      assert.equal(bytes.subarray(12, 16).toString(), 'IHDR');
      const w = bytes.readUInt32BE(16),
        h = bytes.readUInt32BE(20);
      assert.ok(w > 0 && h > 0 && Math.max(w, h) <= 1600);
      assert.equal(w < h, page === 1);
    }
    const first = path.join(dest, 'page-1.png');
    const before = await readFile(first);
    assert.notEqual(run('1', '1').status, 0);
    assert.deepEqual(await readFile(first), before);
    assert.notEqual(run('3', '3').status, 0);
  },
);
