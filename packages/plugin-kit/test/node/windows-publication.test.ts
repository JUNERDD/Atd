import { link, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { it, expect } from 'vitest';
import { publishWindowsTree } from '../../src/node/publish-tree.js';
import { tempDir } from './helpers.js';

it('publishes independent identities for reviewed hard links and charges each copy to the budget', async () => {
  const root = await tempDir();
  const tree = path.join(root, 'tree');
  const revision = path.join(root, 'revision');
  await mkdir(tree);
  const original = path.join(tree, 'original');
  await writeFile(original, 'abc');
  await link(original, path.join(tree, 'alias'));
  await expect(publishWindowsTree(tree, revision, { maxBytes: 5, maxFiles: 2 })).rejects.toThrow(
    /larger/,
  );
  expect((await stat(original)).nlink).toBe(2);
  await publishWindowsTree(tree, revision, { maxBytes: 6, maxFiles: 2 });
  for (const file of ['original', 'alias']) {
    expect((await stat(path.join(revision, file))).nlink).toBe(1);
    expect(await readFile(path.join(revision, file), 'utf8')).toBe('abc');
  }
});
