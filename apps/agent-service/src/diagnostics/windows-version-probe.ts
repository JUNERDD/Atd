import { open, realpath, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

interface VersionCommand {
  file: string;
  args: readonly string[];
  cwd?: string;
}

const CMD_LAUNCHERS = new Set(['npx', 'git', 'uv', 'uvx', 'rg']);
const EXTENSIONS = new Set(['.exe', '.com', '.cmd', '.bat']);

async function regularFile(file: string): Promise<boolean> {
  return (await stat(file).catch(() => null))?.isFile() ?? false;
}

async function findWindowsCommand(file: string): Promise<string | undefined> {
  const extensions = (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').toLowerCase().split(';');
  const directories =
    path.isAbsolute(file) || path.basename(file) !== file
      ? [path.dirname(path.resolve(file))]
      : ((process.env.Path ?? '')
          .match(/(?:"[^"]*"|[^;])+/g)
          ?.map((entry) => path.resolve(entry.trim().replace(/^"(.*)"$/, '$1'))) ?? []);
  const name = path.basename(file);
  const suffix = path.extname(name).toLowerCase();
  const suffixes = EXTENSIONS.has(suffix) ? [''] : extensions.filter((ext) => EXTENSIONS.has(ext));
  for (const cwd of directories) {
    for (const ext of suffixes) {
      const candidate = path.join(cwd, name + ext);
      if (await regularFile(candidate)) return candidate;
    }
  }
  return undefined;
}

async function shimText(file: string): Promise<string | undefined> {
  const input = await open(file, 'r');
  try {
    const bytes = Buffer.alloc(4097);
    const { bytesRead } = await input.read(bytes, 0, bytes.length, 0);
    return bytesRead < bytes.length
      ? bytes.subarray(0, bytesRead).toString('utf8').replaceAll('\r\n', '\n')
      : undefined;
  } finally {
    await input.close();
  }
}

/** Only bypass the standard npx shim when it resolves to app-kit's pinned npm itself. */
async function pinnedNpx(shim: string, cwd: string): Promise<VersionCommand | undefined> {
  try {
    const require = createRequire(import.meta.url);
    const fromKit = createRequire(require.resolve('@atd/app-kit/package.json'));
    const npm = path.dirname(fromKit.resolve('npm/package.json'));
    const cli = await realpath(path.join(cwd, 'node_modules', 'npm', 'bin', 'npx-cli.js'));
    if (path.relative(await realpath(path.join(npm, 'bin', 'npx-cli.js')), cli) !== '') return;
    const expected = await shimText(path.join(npm, 'bin', 'npx.cmd'));
    if (expected === undefined || expected !== (await shimText(shim))) return;
    const node = path.join(cwd, 'node.exe');
    if (await regularFile(node)) return { file: node, args: [cli, '--version'], cwd };
  } catch {
    // A different installation or a custom shim uses the original command under a Windows Job.
  }
}

/** Batch probes run with a fixed, literal local filename. The directory never enters cmd text. */
export async function versionCommand(
  file: string,
  args: readonly string[],
): Promise<VersionCommand | null> {
  if (process.platform !== 'win32') return { file, args };
  const candidate = await findWindowsCommand(file);
  if (!candidate) return null;
  const ext = path.extname(candidate).toLowerCase();
  if (ext === '.exe') return { file: candidate, args };
  const tool = path.basename(candidate, path.extname(candidate)).toLowerCase();
  const fixedArgs =
    (args.length === 1 && args[0] === '--version') ||
    (tool === 'rg' && args.length === 2 && args[0] === '--no-config' && args[1] === '--version');
  if (!CMD_LAUNCHERS.has(tool) || !fixedArgs) return null;
  const cwd = path.dirname(candidate);
  if (tool === 'npx' && ext === '.cmd') {
    const direct = await pinnedNpx(candidate, cwd);
    if (direct) return direct;
  }
  const system = process.env.SystemRoot;
  if (!system || !path.isAbsolute(system)) return null;
  return {
    file: path.join(system, 'System32', 'cmd.exe'),
    args: ['/d', '/v:off', '/c', `.\\${tool}${ext}`, ...args],
    cwd,
  };
}

export function wrongArchitecture(message: string, code?: string, errno?: number): boolean {
  return (
    ['EBADARCH', 'ENOEXEC', 'ERROR_BAD_EXE_FORMAT'].includes(code ?? '') ||
    errno === 86 ||
    errno === 193 ||
    /bad cpu type|EBADARCH|ERROR_BAD_EXE_FORMAT|not a valid Win32 application|os error 193/i.test(
      message,
    )
  );
}
