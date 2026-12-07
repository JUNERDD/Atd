/** Identifies the active Visual Studio developer environment for an MSVC build. */
import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';

const variables = [
  'VSINSTALLDIR',
  'VCToolsInstallDir',
  'WindowsSdkDir',
  'WindowsSDKVersion',
  'INCLUDE',
  'LIB',
  'PROCESSOR_ARCHITECTURE',
];
const optionalVariables = [
  'LIBPATH',
  'PROCESSOR_ARCHITEW6432',
  'UCRTVersion',
  'UniversalCRTSdkDir',
  'VSCMD_ARG_HOST_ARCH',
  'VSCMD_ARG_TGT_ARCH',
];

function inside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..');
}

function pathEntries(entries) {
  return entries
    .split(';')
    .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);
}

async function onPath(executable, searchPath) {
  for (const dir of pathEntries(searchPath)) {
    const found = await realpath(path.join(dir, executable)).catch((error) => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
      throw error;
    });
    if (found) return found;
  }
  return null;
}

export async function windowsMsvcContext(arch, addon, env = process.env) {
  const environment = Object.fromEntries(
    [...variables, ...optionalVariables].map((name) => [name, env[name]?.trim() || null]),
  );
  if (variables.some((name) => environment[name] === null)) return null;
  if (environment.VSCMD_ARG_TGT_ARCH && environment.VSCMD_ARG_TGT_ARCH !== arch) return null;

  const [visualStudio, toolset, sdk] = await Promise.all(
    variables.slice(0, 3).map((name) => realpath(environment[name])),
  );
  if (!inside(path.join(visualStudio, 'VC', 'Tools', 'MSVC'), toolset)) return null;
  if (
    environment.UniversalCRTSdkDir &&
    path.relative(sdk, await realpath(environment.UniversalCRTSdkDir))
  ) {
    return null;
  }
  const sdkVersion = environment.WindowsSDKVersion.replace(/[\\/]+$/, '');
  const ucrtVersion = environment.UCRTVersion || sdkVersion;
  if (![sdkVersion, ucrtVersion].every((version) => /^\d+(\.\d+){3}$/.test(version))) return null;

  const [compiler, linker] = await Promise.all(
    ['cl.exe', 'link.exe'].map((name) => onPath(name, env.PATH ?? '')),
  );
  const bin = path.join(toolset, 'bin');
  if (
    ![compiler, linker].every(
      (file) => file && inside(bin, file) && path.basename(path.dirname(file)) === arch,
    )
  ) {
    return null;
  }

  const sdkInclude = path.join(sdk, 'Include', sdkVersion);
  const msvcLib = path.join(toolset, 'lib', arch);
  const umLib = path.join(sdk, 'Lib', sdkVersion, 'um', arch);
  const ucrtLib = path.join(sdk, 'Lib', ucrtVersion, 'ucrt', arch);
  const include = [
    path.join(toolset, 'include'),
    path.join(sdkInclude, 'um'),
    path.join(sdkInclude, 'shared'),
    path.join(sdk, 'Include', ucrtVersion, 'ucrt'),
  ];
  const library = [msvcLib, umLib, ucrtLib];
  const allowedRoots = [visualStudio, sdk, path.join(path.dirname(sdk), 'NETFXSDK')];
  for (const [variable, required] of [
    ['INCLUDE', include],
    ['LIB', library],
  ]) {
    const configured = await Promise.all(
      pathEntries(environment[variable]).map((entry) => realpath(entry)),
    );
    if (configured.some((dir) => !allowedRoots.some((root) => inside(root, dir)))) return null;
    if (required.some((dir) => !configured.some((entry) => path.relative(dir, entry) === '')))
      return null;
  }

  const files = [
    compiler,
    linker,
    path.join(msvcLib, 'vcruntime.lib'),
    path.join(sdkInclude, 'um', 'Windows.h'),
    path.join(umLib, 'kernel32.lib'),
    path.join(ucrtLib, 'ucrt.lib'),
  ];
  const [toolchain, addonHash] = await Promise.all([
    Promise.all(files.map(async (file) => [file, await hashFile(file)])),
    hashFile(addon).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    }),
  ]);
  return { environment, toolchain, addonHash };
}

async function hashFile(file) {
  return createHash('sha256')
    .update(await readFile(file))
    .digest('hex');
}
