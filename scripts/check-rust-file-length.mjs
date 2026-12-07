#!/usr/bin/env node
/**
 * Enforces the repository's 350-line limit without requiring Swift or Rust on the current host.
 * Checks tracked and new non-ignored sources, including apps/windows/crates/ and this build tooling.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_LINES = 350;
const repository = fileURLToPath(new URL('..', import.meta.url));
const sources = [
  '*.rs',
  '*.ts',
  '*.tsx',
  '*.swift',
  ':(glob)scripts/check*.mjs',
  ':(glob)scripts/dev*.mjs',
  ':(glob)scripts/ensure-windows-helper.mjs',
  ':(glob)scripts/on-*.mjs',
  ':(glob)scripts/packaging/**/*.mjs',
  ':(glob)scripts/test-local-app-data.mjs',
  ':(glob)packages/file-index/scripts/*.mjs',
  ':(glob)apps/windows/scripts/**/*.mjs',
  ':(glob)apps/windows/packaging/**/*.mjs',
  ':(glob)ops/release-downloads/**/*.mjs',
  ':(glob)apps/desktop/src/**/*.mjs',
];

const files = new Set(
  execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...sources],
    {
      cwd: repository,
      encoding: 'utf8',
    },
  ).split('\0'),
);
files.delete('');

const oversized = [];
let checked = 0;
for (const file of files) {
  let source;
  try {
    source = readFileSync(path.join(repository, file), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') continue;
    throw error;
  }
  checked += 1;
  const lines = source === '' ? 0 : source.split(/\r?\n/).length - Number(source.endsWith('\n'));
  if (lines > MAX_LINES) oversized.push(`${file}: ${lines} lines`);
}

if (oversized.length > 0) {
  console.error(`Source files over the ${MAX_LINES}-line limit:\n${oversized.join('\n')}`);
  process.exit(1);
}
console.log(`${checked} source files are within ${MAX_LINES} lines.`);
