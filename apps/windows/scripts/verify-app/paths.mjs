import { lstat, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
export { hashFile } from '../../packaging/release/identity.mjs';

export const servicePath = 'resources/agent-service';
export const nodePath = 'resources/node/node.exe';
export const ripgrepPath = 'resources/node/rg.exe';
export const sandboxPath = 'atd-sandbox-helper.exe';

/** Reject a redirected root or ancestor before interpreting any relative image path. */
export async function physicalLayout(root) {
  const absolute = path.resolve(root);
  const actual = await realpath(absolute);
  if (path.relative(absolute, actual) !== '' || !(await lstat(absolute)).isDirectory())
    throw new Error(`The layout root or a parent is a link or junction: ${absolute}.`);
  return absolute;
}

/** Walk a physical tree, stopping on symbolic links or junctions before following them. */
export async function filesIn(root, predicate = () => true) {
  const files = [];
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`The pack contains a file link: ${file}.`);
      if (entry.isDirectory()) {
        if (process.platform === 'win32' && path.relative(file, await realpath(file)) !== '')
          throw new Error(`The pack contains a junction: ${file}.`);
        await walk(file);
      } else if (!entry.isFile()) {
        throw new Error(`The pack contains an unsupported file: ${file}.`);
      } else if (predicate(entry.name, file)) {
        files.push(file);
      }
    }
  }
  if (!(await lstat(root)).isDirectory())
    throw new Error(`The tree root is a file link or junction: ${root}.`);
  await walk(process.platform === 'win32' ? await physicalLayout(root) : root);
  return files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
