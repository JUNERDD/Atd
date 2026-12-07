import { cp, mkdtemp, readdir, readlink, realpath, rename, rm, symlink } from 'node:fs/promises';
import path from 'node:path';

async function collectJunctions(root: string, dir: string, junctions: Map<string, string>) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) await collectJunctions(root, file, junctions);
    else if (entry.isSymbolicLink() && path.isAbsolute(await readlink(file))) {
      const destination = path.relative(root, await realpath(file));
      if (
        destination === '..' ||
        destination.startsWith(`..${path.sep}`) ||
        path.isAbsolute(destination)
      )
        throw new Error(
          `The plugin junction "${path.relative(root, file)}" points outside its tree.`,
        );
      junctions.set(file, destination);
    }
  }
}

/** Publishes the tree atomically, rebasing Windows junctions to their final absolute targets. */
export async function publishTree(tree: string, target: string): Promise<void> {
  if (process.platform !== 'win32') {
    await rename(tree, target);
    return;
  }

  const root = await realpath(tree);
  const junctions = new Map<string, string>();
  await collectJunctions(root, root, junctions);
  if (junctions.size === 0) {
    await rename(tree, target);
    return;
  }

  // A failed publication leaves the reviewable staging tree intact, including its junctions.
  const scratch = await mkdtemp(path.join(path.dirname(root), 'publish-'));
  const copy = path.join(scratch, 'tree');
  try {
    await cp(root, copy, {
      recursive: true,
      verbatimSymlinks: true,
      filter: (source) => !junctions.has(source),
    });
    for (const [file, to] of junctions) {
      await symlink(path.join(target, to), path.join(copy, path.relative(root, file)), 'junction');
    }
    await rename(copy, target);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
