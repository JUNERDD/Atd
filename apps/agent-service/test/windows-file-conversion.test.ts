import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createFileLoader } from '../dist/file-loader/loader.js';
import { withTempFile } from '../dist/file-loader/process.js';
import { nativeFileTool, runWindowsFileHelper } from '../dist/file-loader/windows-helper.js';

// A one-pixel baseline, little-endian, uncompressed grayscale TIFF. Nothing leaves the fixture.
function tiff(): Buffer {
  const fields = [
    [256, 3, 1],
    [257, 3, 1],
    [258, 3, 8],
    [259, 3, 1],
    [262, 3, 1],
    [273, 4, 122],
    [277, 3, 1],
    [278, 4, 1],
    [279, 4, 1],
  ];
  const bytes = Buffer.alloc(123);
  bytes.write('II');
  bytes.writeUInt16LE(42, 2);
  bytes.writeUInt32LE(8, 4);
  bytes.writeUInt16LE(fields.length, 8);
  for (const [index, field] of fields.entries()) {
    const [tag, type, value] = field as [number, number, number];
    const offset = 10 + 12 * index;
    bytes.writeUInt16LE(tag, offset);
    bytes.writeUInt16LE(type, offset + 2);
    bytes.writeUInt32LE(1, offset + 4);
    bytes.writeUInt32LE(value, offset + 8);
  }
  bytes[122] = 128;
  return bytes;
}

// Vector-only page. An empty OCR result is meaningful only if the Windows recognizer ran.
function drawingPdf(): Buffer {
  const drawing = '0.8 g 20 20 24 24 re f\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 120 120] /Resources <<>> /Contents 4 0 R >>',
    '<< /Length ' + drawing.length + ' >>\nstream\n' + drawing + 'endstream',
  ];
  let source = '%PDF-1.4\n';
  const offsets = [];
  for (const [index, body] of objects.entries()) {
    offsets.push(source.length);
    source += index + 1 + ' 0 obj\n' + body + '\nendobj\n';
  }
  const start = source.length;
  source += 'xref\n0 5\n0000000000 65535 f \n';
  for (const offset of offsets) source += String(offset).padStart(10, '0') + ' 00000 n \n';
  source += 'trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n' + start + '\n%%EOF\n';
  return Buffer.from(source, 'ascii');
}

test(
  'Windows image input uses the installed WIC TIFF codec',
  { skip: process.platform !== 'win32' },
  async () => {
    const result = await createFileLoader().load({ bytes: tiff(), name: 'fixture.tif' });
    assert.ok(result.kind === 'image', result.kind === 'text' ? result.text : undefined);
    assert.equal(result.mime, 'image/jpeg');
    assert.deepEqual(Array.from(result.bytes.subarray(0, 2)), [0xff, 0xd8]);
  },
);

test(
  'Windows PDF image-only page reports the engine result or the exact missing capability',
  { skip: process.platform !== 'win32' },
  async () => {
    const result = await createFileLoader().load(
      { bytes: drawingPdf(), name: 'drawing.pdf' },
      { recognize: { tokens: 4096 } },
    );
    assert.equal(result.kind, 'text');
    if (result.kind === 'text') {
      if (/ocr_package_identity_missing|ocr_language_missing/.test(result.text)) {
        assert.match(result.text, /text recognition failed/);
        return;
      }
      assert.doesNotMatch(result.text, /recognition failed|unsupported|recognition stopped/i);
      assert.match(result.text, /no text was recognized|was recognized on this computer/i);
    }
  },
);

test(
  'Packaged helper identifies its own application and recognizes a temporary image',
  {
    skip: process.platform !== 'win32',
  },
  async (t) => {
    const packaged = process.env.ATD_TEST_PACKAGED_SANDBOX_HELPER;
    const expected = process.env.ATD_TEST_OCR_APP_USER_MODEL_ID;
    const options = { timeoutMs: 20_000, maxBuffer: 256 * 1024 };
    const run = (args: string[]) =>
      packaged
        ? runWindowsFileHelper(packaged, args, options)
        : nativeFileTool(args, runWindowsFileHelper, options);
    if (packaged) assert.ok(expected, 'The package gate requires its expected AppUserModelID.');
    let status;
    try {
      status = await run(['ocr-status']);
    } catch (error) {
      if (!packaged && !expected && /ocr_package_identity_missing/.test(String(error))) {
        t.skip('The checkout helper reports that it has no package identity.');
        return;
      }
      throw error;
    }
    const identity = JSON.parse(status.stdout.toString('utf8')) as {
      packageFullName: string;
      packageFamilyName: string;
      appUserModelId: string;
      languages: string[];
    };
    assert.ok(identity.packageFullName);
    assert.match(identity.packageFamilyName, /^com\.junerdd\.ai(?:\.dev)?_[a-z0-9]+$/);
    assert.equal(identity.appUserModelId, identity.packageFamilyName + '!SandboxHelper');
    if (expected) assert.equal(identity.appUserModelId, expected);
    const bytes = await readFile(new URL('./fixtures/windows-ocr.png', import.meta.url));
    await withTempFile(bytes, 'png', async (file) => {
      if (!packaged && !expected && identity.languages.length === 0) {
        await assert.rejects(run(['image-ocr', file]), /ocr_language_missing/);
        t.skip('The helper reports no installed Windows OCR language.');
        return;
      }
      assert.ok(identity.languages.length > 0);
      const result = await run(['image-ocr', file]);
      assert.match(result.stdout.toString('utf8'), /2026/);
    });
  },
);
