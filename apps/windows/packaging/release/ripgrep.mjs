import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { requireArchitecture } from '../../scripts/verify-app/pe.mjs';
import { sha256 } from './identity.mjs';
import { download, run } from './tools.mjs';

const version = '16.0.0';
const builds = {
  x64: [
    'x86_64-pc-windows-msvc',
    'f418ae83e63046a94a7b5f3a44bf3a169f66e689164856ecee02547131c73931',
  ],
  arm64: [
    'aarch64-pc-windows-msvc',
    '3302ede09745d33ca2b287bf3c6434c54cb35c3b408a7d3a265939961add5a1a',
  ],
};

export async function prepareRipgrep(directory, { checkPath = true } = {}) {
  const arch = process.arch;
  if (process.platform !== 'win32' || !builds[arch])
    throw new Error('Requires native Windows x64 or arm64.');
  if (checkPath) {
    for (const item of process.env.PATH.split(path.delimiter).filter(Boolean)) {
      try {
        const exe = path.resolve(item.replace(/^"|"$/g, ''), 'rg.exe');
        await requireArchitecture(exe, arch);
        return path.dirname(exe);
      } catch {}
    }
  }
  await mkdir(directory, { recursive: true });
  const [target, digest] = builds[arch];
  const name = `ripgrep-${version}-${target}`;
  const zip = path.join(directory, `${name}.zip`);
  await download(
    `https://github.com/BurntSushi/ripgrep/releases/download/${version}/${name}.zip`,
    zip,
    {
      follow: true,
      limit: 16 * 1024 * 1024,
    },
  );
  if ((await sha256(zip)) !== digest)
    throw new Error('The Windows ripgrep ZIP failed its pinned digest.');
  await run('tar.exe', ['-xf', zip, '-C', directory]);
  const result = path.join(directory, name);
  await requireArchitecture(path.join(result, 'rg.exe'), arch);
  return result;
}
