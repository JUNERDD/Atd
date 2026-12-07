import path from 'node:path';
import type { Toolchain } from './toolchain.js';
import type { WindowsPackageInput, WindowsToolchainCopy } from './windows-toolchain-copy.js';

function names(value: unknown): string[] {
  return value !== null && typeof value === 'object' ? Object.keys(value) : [];
}

/** Follow resolved package edges, including platform bindings and npm's bundled packages. */
export function collectInstalledPackages(
  root: string,
  readJson: (file: string) => Record<string, unknown>,
  resolvePackage: (name: string, from: string) => string | undefined,
  excludeRootImports: readonly string[] = [],
): WindowsPackageInput[] {
  const packages = new Map<string, WindowsPackageInput>();
  const pending = [root];
  for (let source = pending.pop(); source !== undefined; source = pending.pop()) {
    if (packages.has(source)) continue;
    const manifest = readJson(path.join(source, 'package.json'));
    const optional = new Set(names(manifest.optionalDependencies));
    const required = new Set(names(manifest.dependencies).filter((name) => !optional.has(name)));
    // The UI package exposes TSX sources. Its development React types are part of Atd's
    // compiler inputs even in a production install, where app-kit supplies those pinned types.
    const uiTypes =
      manifest.name === '@atd/ui'
        ? ['@types/react', '@types/react-dom'].filter((name) =>
            names(manifest.devDependencies).includes(name),
          )
        : [];
    const dependencies = new Set([
      ...required,
      ...optional,
      ...names(manifest.peerDependencies),
      ...uiTypes,
    ]);
    const imports = new Map<string, string>();
    for (const name of dependencies) {
      if (source === root && excludeRootImports.includes(name)) continue;
      const dependency =
        resolvePackage(name, source) ??
        (uiTypes.includes(name) ? resolvePackage(name, root) : undefined);
      if (dependency === undefined) {
        if (required.has(name) || uiTypes.includes(name))
          throw new Error(`Cannot find ${name} from ${source}.`);
      } else {
        imports.set(name, dependency);
        pending.push(dependency);
      }
    }
    packages.set(source, { source, imports });
  }
  return [...packages.values()];
}

/** Mirror the installed module graph and map the original toolchain's tools and entry files. */
export function mappedToolchain(toolchain: Toolchain, copy: WindowsToolchainCopy): Toolchain {
  // Bundled packages (notably npm's dependencies) can be discovered below other package roots.
  const sources = [...copy.packages].sort(([a], [b]) => b.length - a.length);
  const map = (file: string): string => {
    for (const [source, target] of sources) {
      const relative = path.relative(source, file);
      if (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
        return path.join(target, relative);
    }
    throw new Error(`The Windows toolchain could not map ${file}.`);
  };
  return {
    ...toolchain,
    root: map(toolchain.root),
    packageJson: map(toolchain.packageJson),
    runtimeDir: map(toolchain.runtimeDir),
    builderScript: map(toolchain.builderScript),
    readRoots: [copy.root],
    cssAliases: toolchain.cssAliases.map(({ specifier, file }) => ({ specifier, file: map(file) })),
    sdk: {
      client: map(toolchain.sdk.client),
      server: map(toolchain.sdk.server),
      plugin: map(toolchain.sdk.plugin),
    },
    tsc: map(toolchain.tsc),
    typePackages: Object.fromEntries(
      Object.entries(toolchain.typePackages).map(([name, source]) => [name, map(source)]),
    ),
  };
}
