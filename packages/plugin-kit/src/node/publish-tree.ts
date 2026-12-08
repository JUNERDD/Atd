import {
  cp,
  lstat,
  mkdtemp,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
} from 'node:fs/promises';
import path from 'node:path';
import type { FetchLimits } from './installer.js';
import { createBudget, DEFAULT_LIMITS } from './limits.js';
import { isPathInside, stripWindowsNamespace } from './windows-path.js';

interface Publication {
  junctions: Map<string, string>;
  hardlinks: Map<string, bigint>;
  budget: ReturnType<typeof createBudget>;
}

async function inspectTree(root: string, dir: string, plan: Publication) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) await inspectTree(root, file, plan);
    else if (entry.isFile()) {
      const info = await lstat(file, { bigint: true });
      plan.budget.add(Number(info.size));
      if (info.nlink > 1n) {
        const id = `${info.dev}:${info.ino}`;
        plan.hardlinks.set(id, (plan.hardlinks.get(id) ?? info.nlink) - 1n);
      }
    } else if (
      entry.isSymbolicLink() &&
      path.isAbsolute(stripWindowsNamespace(await readlink(file)))
    ) {
      const target = await realpath(file);
      if (!isPathInside(target, root))
        throw new Error(
          `The plugin junction "${path.relative(root, file)}" points outside its tree.`,
        );
      plan.junctions.set(file, path.relative(root, target));
    }
  }
}

/** Publishes the tree atomically, rebasing Windows junctions to their final absolute targets. */
export async function publishTree(
  tree: string,
  target: string,
  limits = DEFAULT_LIMITS,
): Promise<void> {
  if (process.platform !== 'win32') {
    await rename(tree, target);
    return;
  }

  await publishWindowsTree(tree, target, limits);
}

export async function publishWindowsTree(
  tree: string,
  target: string,
  limits: FetchLimits,
): Promise<void> {
  const root = await realpath(tree);
  const canonicalTarget = path.join(await realpath(path.dirname(target)), path.basename(target));
  const junctions = new Map<string, string>();
  const hardlinks = new Map<string, bigint>();
  await inspectTree(root, root, { junctions, hardlinks, budget: createBudget(limits) });
  if ([...hardlinks.values()].some((unaccounted) => unaccounted !== 0n))
    throw new Error('A plugin hard link has a name outside the reviewed tree.');
  if (junctions.size === 0 && hardlinks.size === 0) {
    await rename(root, canonicalTarget);
    return;
  }

  // cp creates distinct file identities for each reviewed name. Keep staging intact for retries.
  const scratch = await mkdtemp(path.join(path.dirname(root), 'publish-'));
  const copy = path.join(scratch, 'tree');
  try {
    await cp(root, copy, {
      recursive: true,
      verbatimSymlinks: true,
      filter: (source) => !junctions.has(source),
    });
    for (const [file, to] of junctions) {
      await symlink(
        path.join(canonicalTarget, to),
        path.join(copy, path.relative(root, file)),
        'junction',
      );
    }
    await rename(copy, canonicalTarget);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
