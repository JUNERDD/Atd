import {
  link,
  mkdir,
  readFile,
  readlink,
  realpath,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { copyTree } from '../../src/node/fetch-local.js';
import { hashTree } from '../../src/node/hash.js';
import { createPluginInstaller } from '../../src/node/installer.js';
import { publishWindowsTree } from '../../src/node/publish-tree.js';
import { memorySecrets, SKILL_MD, tempDir } from './helpers.js';

const LIMITS = { maxBytes: 1024 * 1024, maxFiles: 100 };

describe('Windows tree publication, copyTree junctions, and aliased root hashing', () => {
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

  it('copyTree materializes in-root junctions and relative directory links on Windows and preserves them across rollback', async () => {
    const base = await realpath(await tempDir());
    const physicalSource = path.join(base, 'physical-source');
    const aliasedSource = path.join(base, 'aliased-source');
    const outside = path.join(base, 'outside');
    await mkdir(path.join(physicalSource, 'shared'), { recursive: true });
    await mkdir(path.join(physicalSource, 'nested'), { recursive: true });
    await mkdir(path.join(physicalSource, 'node_modules', 'dep'), { recursive: true });
    await mkdir(outside, { recursive: true });
    await writeFile(path.join(physicalSource, 'SKILL.md'), SKILL_MD);
    await writeFile(path.join(physicalSource, 'shared', 'helper.txt'), 'shared-body');
    await symlink(physicalSource, aliasedSource, 'junction');

    await symlink(
      path.join(physicalSource, 'shared'),
      path.join(physicalSource, 'junction-dir'),
      'junction',
    );
    await symlink(outside, path.join(physicalSource, 'outside-dir'), 'junction');
    await symlink(physicalSource, path.join(physicalSource, 'self-dir'), 'junction');
    await symlink(
      path.join(physicalSource, 'node_modules', 'dep'),
      path.join(physicalSource, 'excluded-link'),
      'junction',
    );
    if (process.platform !== 'win32') {
      await symlink('../shared', path.join(physicalSource, 'nested', 'rel-dir'));
      await symlink('SKILL.md', path.join(physicalSource, 'file-link'));
      await symlink('../../../outside', path.join(physicalSource, 'nested', 'escape'));
    }

    const staged = path.join(base, 'staged');
    const dropped = await copyTree(aliasedSource, staged, LIMITS, { windows: true });
    expect(dropped).toEqual(
      process.platform === 'win32'
        ? ['excluded-link', 'outside-dir', 'self-dir']
        : ['excluded-link', 'file-link', 'nested/escape', 'outside-dir', 'self-dir'],
    );
    expect(await readlink(path.join(staged, 'junction-dir'))).toBe(path.join(staged, 'shared'));
    expect(await readFile(path.join(staged, 'junction-dir', 'helper.txt'), 'utf8')).toBe(
      'shared-body',
    );
    if (process.platform !== 'win32') {
      expect(await readlink(path.join(staged, 'nested', 'rel-dir'))).toBe(
        path.join(staged, 'shared'),
      );
    }

    const stagedHash = await hashTree(staged, { windows: true });
    const published = path.join(base, 'published');
    await publishWindowsTree(staged, published, LIMITS);
    expect(await readlink(path.join(published, 'junction-dir'))).toBe(
      path.join(published, 'shared'),
    );
    expect(await hashTree(published, { windows: true })).toBe(stagedHash);

    const rolledBack = path.join(base, 'rolled-back');
    expect(await copyTree(published, rolledBack, LIMITS, { windows: true })).toEqual([]);
    expect(await readlink(path.join(rolledBack, 'junction-dir'))).toBe(
      path.join(rolledBack, 'shared'),
    );
    expect(await hashTree(rolledBack, { windows: true })).toBe(stagedHash);
  });

  it('produces identical revision and runtimeContentHash across aliased roots, publication, and startup renormalize', async () => {
    const base = await realpath(await tempDir());
    const physicalRoot = path.join(base, 'physical-store');
    const aliasedRoot = path.join(base, 'short~1-store');
    await mkdir(physicalRoot, { recursive: true });
    await symlink(physicalRoot, aliasedRoot, 'junction');

    const makeStaged = async (name: string) => {
      const aliasedTree = path.join(aliasedRoot, 'staging', name, 'tree');
      await mkdir(path.join(aliasedTree, 'runtime'), { recursive: true });
      await mkdir(path.join(aliasedTree, 'shared'), { recursive: true });
      await writeFile(path.join(aliasedTree, 'runtime', 'index.mjs'), 'export default {};');
      await writeFile(path.join(aliasedTree, 'shared', 'chunk.mjs'), 'export const v = 1;');
      const realTree = await realpath(aliasedTree);
      await symlink(
        path.join(realTree, 'shared'),
        path.join(realTree, 'runtime', 'shared'),
        'junction',
      );
      return { aliasedTree, realTree };
    };

    const first = await makeStaged('preview-1');
    const second = await makeStaged('preview-2');
    const previewHash = await hashTree(first.aliasedTree, { windows: true });
    expect(previewHash).toBe(await hashTree(first.realTree, { windows: true }));
    expect(previewHash).toBe(await hashTree(second.aliasedTree, { windows: true }));

    const previewRuntimeHash = await hashTree(path.join(first.aliasedTree, 'runtime'), {
      windows: true,
    });
    expect(previewRuntimeHash).toBe(
      await hashTree(path.join(first.realTree, 'runtime'), { windows: true }),
    );

    const aliasedRevisions = path.join(aliasedRoot, 'revisions', 'demo-plugin');
    await mkdir(aliasedRevisions, { recursive: true });
    const aliasedRevision = path.join(aliasedRevisions, previewHash);
    await publishWindowsTree(first.aliasedTree, aliasedRevision, LIMITS);

    const realRevision = path.join(physicalRoot, 'revisions', 'demo-plugin', previewHash);
    expect(await readlink(path.join(realRevision, 'runtime', 'shared'))).toBe(
      path.join(realRevision, 'shared'),
    );
    expect(await hashTree(aliasedRevision, { windows: true })).toBe(previewHash);
    expect(await hashTree(path.join(aliasedRevision, 'runtime'), { windows: true })).toBe(
      previewRuntimeHash,
    );

    const pluginSrc = path.join(base, 'agent-bundle');
    await mkdir(path.join(pluginSrc, 'runtime'), { recursive: true });
    await mkdir(path.join(pluginSrc, 'shared'), { recursive: true });
    await writeFile(
      path.join(pluginSrc, 'plugin.json'),
      JSON.stringify({
        $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
        name: 'aliased-runtime-plugin',
        version: '1.0.0',
        description: 'Aliased store runtime hash test',
        extensions: {
          'best.atd': {
            engines: { atd: '^1.0.0' },
            runtime: { entry: 'runtime/index.mjs' },
          },
        },
      }),
    );
    await writeFile(path.join(pluginSrc, 'runtime', 'index.mjs'), 'export default {};');
    await writeFile(path.join(pluginSrc, 'shared', 'lib.mjs'), 'export const ok = true;');
    await symlink(
      process.platform === 'win32' ? path.join(pluginSrc, 'shared') : '../shared',
      path.join(pluginSrc, 'runtime', 'shared'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );

    const installer = createPluginInstaller({
      root: path.join(aliasedRoot, 'installer'),
      secrets: memorySecrets(),
      hostApiVersion: '1.0.0',
    });
    const published = await installer.publish({
      dir: pluginSrc,
      taskId: '11111111-1111-4111-8111-111111111111',
    });
    expect(published.fingerprint.runtimeContentHash).toMatch(/^[0-9a-f]{32}$/);
    const renormalized = await installer.renormalize();
    expect(renormalized).toEqual({ changed: [], needsReview: ['aliased-runtime-plugin'] });
    const after = await installer.get('aliased-runtime-plugin');
    expect(after?.fingerprint.runtimeContentHash).toBe(published.fingerprint.runtimeContentHash);
  });
});
