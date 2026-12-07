import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Step 1–2 of an app or plugin build: copy the agent-written source (`output/app/`, a task's
 * `plugin/`) into a staging directory the toolchain reads, refusing anything that could steer the
 * toolchain or reach outside the source. The builder never runs agent JavaScript: it loads no
 * config files and no Vite plugins, so files that tools would otherwise pick up (package
 * manifests, Vite/Tailwind/PostCSS/TypeScript configs) are refused, as are the Tailwind CSS
 * directives that load JavaScript into the builder (`@plugin`, `@config`) or point its native
 * scanner at other paths (`@source`, `@reference`). What each kind must contain is its own rule
 * (`StagingRules`); plugins stage through `staging-plugin.ts`.
 */

export const MAX_TOTAL_BYTES = 16 * 1024 * 1024;
export const MAX_FILE_BYTES = 8 * 1024 * 1024;
export const MAX_FILES = 2000;
const MAX_ERRORS = 100;

export type StagingErrorCode =
  | 'source_missing'
  | 'staging_not_empty'
  | 'symlink'
  | 'hidden_file'
  | 'node_modules'
  | 'special_file'
  | 'executable'
  | 'reserved_file'
  | 'file_too_large'
  | 'total_too_large'
  | 'too_many_files'
  | 'css_directive'
  | 'missing_file'
  /** A plugin surface folder that is not named like a plugin item. */
  | 'invalid_name';

export interface StagingError {
  code: StagingErrorCode;
  /** Relative to the source root, with `/` separators; `''` for the source as a whole. */
  path: string;
  message: string;
}

/**
 * Source that passed the staging rules. Only `prepareStaging` makes one, so `buildApp` and
 * `typecheckApp` cannot be pointed at an unchecked directory.
 */
export class StagedApp {
  readonly #dir: string;
  /** Whether the app has a backend (`server/index.ts`). */
  readonly hasServer: boolean;
  readonly files: number;
  readonly bytes: number;
  constructor(dir: string, hasServer: boolean, files: number, bytes: number) {
    this.#dir = dir;
    this.hasServer = hasServer;
    this.files = files;
    this.bytes = bytes;
  }
  /** The staging directory (a realpath). */
  get dir(): string {
    return this.#dir;
  }
}

export type StagingResult = { ok: true; app: StagedApp } | { ok: false; errors: StagingError[] };

/** What one kind of source must contain, and the word its messages use for it. */
export interface StagingRules {
  subject: 'app' | 'plugin';
  /** The errors of a source whose files (relative paths) lack what its kind needs. */
  check: (paths: readonly string[]) => StagingError[];
}

/** A source that passed its rules, copied: the staging directory (a realpath) and its files. */
export interface StagedSource {
  dir: string;
  /** Relative paths with `/` separators. */
  paths: string[];
  bytes: number;
}

/** File names (case-insensitive) that configure a tool, which only the service may write. */
const RESERVED = [
  /^package\.json$/,
  /^package-lock\.json$/,
  /^pnpm-workspace\.yaml$/,
  /^pnpm-lock\.yaml$/,
  /^yarn\.lock$/,
  /^vite\.config\./,
  /^vitest\.config\./,
  /^tailwind\.config\./,
  /^postcss\.config\./,
  /^tsconfig(\..*)?\.json$/,
  /^jsconfig\.json$/,
];
const WINDOWS_EXECUTABLE = /\.(exe|bat|cmd|com|ps1|vbs|msi|dll|scr)$/i;
const CSS_DIRECTIVE = /@(plugin|config|source|reference)\b/;

interface SourceFile {
  relative: string;
  absolute: string;
  size: number;
  /** Identity at validation time; the copy refuses a file that changed identity since. */
  dev: number;
  ino: number;
}

/**
 * The first Tailwind directive in a stylesheet that loads JavaScript into the builder or points
 * its scanner elsewhere, with its line; comments are blanked (keeping line numbers) first. Shared
 * by app CSS here and package CSS in the dependency tree audit.
 */
export function cssDirective(text: string): { directive: string; line: number } | null {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));
  const match = CSS_DIRECTIVE.exec(code);
  if (!match) return null;
  return { directive: match[1] ?? '', line: code.slice(0, match.index).split('\n').length };
}

/** Checks one CSS file. */
function cssErrors(relative: string, text: string, subject: string): StagingError[] {
  const found = cssDirective(text);
  if (!found) return [];
  return [
    {
      code: 'css_directive',
      path: relative,
      message: `${relative}:${found.line}: "@${found.directive}" is not allowed in ${subject} CSS.`,
    },
  ];
}

async function walk(root: string, subject: string, errors: StagingError[]): Promise<SourceFile[]> {
  const files: SourceFile[] = [];
  const visit = async (dir: string) => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const absolute = path.join(dir, entry.name);
      const relative = path.relative(root, absolute).split(path.sep).join('/');
      const fail = (code: StagingErrorCode, message: string) =>
        errors.push({ code, path: relative, message });
      if (entry.name.startsWith('.'))
        fail('hidden_file', `${relative}: hidden files are not allowed.`);
      else if (entry.name.toLowerCase() === 'node_modules')
        fail('node_modules', `${relative}: ${subject}s cannot ship node_modules.`);
      else if (entry.isSymbolicLink())
        fail('symlink', `${relative}: symbolic links are not allowed.`);
      else if (entry.isDirectory()) await visit(absolute);
      else if (!entry.isFile())
        fail('special_file', `${relative}: only regular files are allowed.`);
      else if (RESERVED.some((pattern) => pattern.test(entry.name.toLowerCase()))) {
        fail(
          'reserved_file',
          `${relative}: the build writes its own ${entry.name}; remove this file.`,
        );
      } else {
        const stat = await fs.lstat(absolute);
        const executable =
          process.platform === 'win32'
            ? WINDOWS_EXECUTABLE.test(entry.name)
            : (stat.mode & 0o111) !== 0;
        if (executable) fail('executable', `${relative}: executable files are not allowed.`);
        else if (stat.size > MAX_FILE_BYTES)
          fail('file_too_large', `${relative}: larger than 8 MiB.`);
        else files.push({ relative, absolute, size: stat.size, dev: stat.dev, ino: stat.ino });
      }
    }
  };
  await visit(root);
  return files;
}

/**
 * The opened handle must still refer to the validated inode, including on Windows where
 * `open` does not support `O_NOFOLLOW`.
 */
async function readValidated(file: SourceFile, subject: string): Promise<Buffer> {
  const noFollow = process.platform === 'win32' ? 0 : constants.O_NOFOLLOW;
  const handle = await fs.open(file.absolute, constants.O_RDONLY | noFollow);
  try {
    const stat = await handle.stat();
    if (
      !stat.isFile() ||
      stat.dev !== file.dev ||
      stat.ino !== file.ino ||
      stat.size !== file.size
    ) {
      throw new Error(`${file.relative} changed while the ${subject} was being staged.`);
    }
    const bytes = Buffer.alloc(file.size);
    for (let offset = 0; offset < bytes.length;) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0)
        throw new Error(`${file.relative} changed while the ${subject} was being staged.`);
      offset += bytesRead;
    }
    return bytes;
  } finally {
    await handle.close();
  }
}

async function isEmptyOrMissing(dir: string): Promise<boolean> {
  try {
    return (await fs.readdir(dir)).length === 0;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return true;
    throw error;
  }
}

/** `missing_file` for each of `required` that `paths` lacks. */
export function missingFiles(
  paths: readonly string[],
  required: readonly string[],
): StagingError[] {
  return required
    .filter((file) => !paths.includes(file))
    .map((file) => ({ code: 'missing_file', path: file, message: `${file} is required.` }));
}

/**
 * Validates `srcDir` against the shared refusals and limits and `rules`, and copies it into
 * `stagingDir` (which must be missing or empty). Every violation is reported, up to 100; nothing
 * is copied unless the source passes. Copies are written `0644`, whatever the source mode.
 */
export async function stageSource(
  srcDir: string,
  stagingDir: string,
  rules: StagingRules,
): Promise<{ ok: true; source: StagedSource } | { ok: false; errors: StagingError[] }> {
  const { subject } = rules;
  const fail = (code: StagingErrorCode, message: string) => ({
    ok: false as const,
    errors: [{ code, path: '', message }],
  });
  const source = await fs.realpath(srcDir).catch(() => null);
  if (!source || !(await fs.stat(source)).isDirectory()) {
    return fail('source_missing', `${srcDir} is not a directory.`);
  }
  if (!(await isEmptyOrMissing(stagingDir))) {
    return fail('staging_not_empty', `${stagingDir} must be missing or empty.`);
  }

  const errors: StagingError[] = [];
  const files = await walk(source, subject, errors);
  const bytes = files.reduce((sum, file) => sum + file.size, 0);
  if (bytes > MAX_TOTAL_BYTES) {
    errors.push({
      code: 'total_too_large',
      path: '',
      message: `The ${subject} source exceeds 16 MiB.`,
    });
  }
  if (files.length > MAX_FILES) {
    errors.push({
      code: 'too_many_files',
      path: '',
      message: `The ${subject} has more than ${MAX_FILES} files.`,
    });
  }
  const paths = files.map((file) => file.relative);
  errors.push(...rules.check(paths));
  const content = new Map<string, Buffer>();
  const copy = errors.length === 0;
  for (const file of files) {
    if (copy || file.relative.endsWith('.css')) {
      const bytes = await readValidated(file, subject);
      if (process.platform === 'win32' && bytes[0] === 0x4d && bytes[1] === 0x5a) {
        errors.push({
          code: 'executable',
          path: file.relative,
          message: `${file.relative}: executable files are not allowed.`,
        });
      }
      if (file.relative.endsWith('.css'))
        errors.push(...cssErrors(file.relative, bytes.toString('utf8'), subject));
      if (copy) content.set(file.relative, bytes);
    }
  }
  if (errors.length > 0) return { ok: false, errors: errors.slice(0, MAX_ERRORS) };

  await fs.mkdir(stagingDir, { recursive: true });
  const target = await fs.realpath(stagingDir);
  for (const [relative, bytes] of content) {
    const destination = path.join(target, ...relative.split('/'));
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.writeFile(destination, bytes, { mode: 0o644 });
  }
  return { ok: true, source: { dir: target, paths, bytes } };
}

const APP_RULES: StagingRules = {
  subject: 'app',
  check: (paths) => missingFiles(paths, ['atd-app.json', 'web/index.html']),
};

/** Stages an app source (`stageSource`), which needs `atd-app.json` and `web/index.html`. */
export async function prepareStaging(srcDir: string, stagingDir: string): Promise<StagingResult> {
  const staged = await stageSource(srcDir, stagingDir, APP_RULES);
  if (!staged.ok) return staged;
  const { dir, paths, bytes } = staged.source;
  const hasServer = paths.includes('server/index.ts');
  return { ok: true, app: new StagedApp(dir, hasServer, paths.length, bytes) };
}
