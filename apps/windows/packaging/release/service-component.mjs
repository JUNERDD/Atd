import { createHash } from 'node:crypto';
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { archiveName, COMPUTER_BROWSER } from '../../../../scripts/packaging/addons/layout.mjs';
import { readLockedArchive } from '../../../../scripts/packaging/verify-app/addon-checks.mjs';
import { checkBuildLock } from '../../../../scripts/packaging/addons/schema.mjs';
import {
  filesIn,
  nodePath,
  physicalLayout,
  ripgrepPath,
  servicePath,
} from '../../scripts/verify-app/paths.mjs';
import { assetNames, readJson, releaseVersion, sha256 } from './identity.mjs';
import { repo, run } from './tools.mjs';

export const componentReceipt = 'service-component.json';
const order = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
const hash = (input) => createHash('sha256').update(input).digest('hex');

const describe = (directory) => ({
  layout: path.join(directory, 'layout'),
  addonsDir: path.join(directory, 'addons'),
});

const text = async (command, args) =>
  (await run(command, args, { capture: true })).trim().replaceAll('\r\n', '\n');

export async function serviceComponentInputs(version, arch = process.arch) {
  releaseVersion(version);
  if (process.platform !== 'win32' || arch !== process.arch || !['arm64', 'x64'].includes(arch))
    throw new Error('The release service component requires native Windows Node.');
  // All tracked inputs are covered, including packaging code, workspace manifests,
  // patch files, both lockfiles, runtime pins and optional dependency selectors.
  await run('git.exe', ['diff', '--quiet', 'HEAD', '--']);
  const status = await text('git.exe', ['ls-files', '--others', '--exclude-standard']);
  if (status) throw new Error('The release component requires a clean source checkout.');
  const toolchainFile = process.env.ATD_WINDOWS_NATIVE_TOOLCHAIN;
  if (!toolchainFile) throw new Error('Prepare the matching Windows release toolchain first.');
  const toolchain = await readJson(toolchainFile);
  const gitTree = await text('git.exe', ['rev-parse', 'HEAD^{tree}']);
  if (!/^[a-f0-9]{40}$/.test(gitTree)) throw new Error('The component source tree is missing.');
  return {
    schemaVersion: 1,
    kind: 'windows-service',
    platform: 'win32',
    arch,
    version,
    gitTree,
    checkoutEol: hash(await text('git.exe', ['ls-files', '--eol'])),
    packageLock: await sha256(path.join(repo, 'pnpm-lock.yaml')),
    cargoLock: await sha256(path.join(repo, 'Cargo.lock')),
    node: {
      version: process.version,
      sha256: await sha256(process.execPath),
    },
    rust: {
      compiler: await text('rustc.exe', ['-vV']),
      compilerSha256: await sha256(await text('rustup.exe', ['which', 'rustc'])),
      cargoSha256: await sha256(await text('rustup.exe', ['which', 'cargo'])),
    },
    toolchain,
  };
}

export const componentKey = (inputs) => 'atd-win-service-v1-' + hash(JSON.stringify(inputs));

async function browserPins({ layout, addonsDir }, { arch, version, node, toolchain }) {
  const names = assetNames(version, arch);
  const published = path.join(addonsDir, names.lock);
  const lock = await readJson(published);
  checkBuildLock(lock, arch, names.lock, 'win32');
  const required = new Set([...lock.addons.map(archiveName), names.lock]);
  const actual = await readdir(addonsDir);
  if (required.size !== actual.length || actual.some((name) => !required.has(name)))
    throw new Error('The service component has unexpected add-on files.');
  const stagedNode = await sha256(path.join(layout, nodePath));
  if (
    stagedNode !== node.sha256 ||
    (await sha256(path.join(layout, ripgrepPath))) !== toolchain.ripgrep
  )
    throw new Error('The staged Node or rg does not match the native component toolchain.');

  if (
    (await sha256(published)) !== (await sha256(path.join(layout, servicePath, 'addons.lock.json')))
  )
    throw new Error('The service component has two different add-on locks.');
  let browserManifestSha256;
  for (const artifact of lock.addons) {
    const { manifestSha256 } = await readLockedArchive(
      artifact,
      path.join(addonsDir, archiveName(artifact)),
      version,
    );
    if (artifact.id === COMPUTER_BROWSER) browserManifestSha256 = manifestSha256;
  }
  return {
    ATD_WINDOWS_BROWSER_NODE_SHA256: stagedNode,
    ATD_WINDOWS_BROWSER_MANIFEST_SHA256: browserManifestSha256,
  };
}

function safeSegment(segment) {
  return (
    segment.length > 0 &&
    segment !== '.' &&
    segment !== '..' &&
    !/[\\:<>|"*?]/.test(segment) &&
    !/[ .]$/.test(segment) &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment) &&
    ![...segment].some((char) => char.charCodeAt(0) < 32)
  );
}

function allowedFile(relative) {
  return (
    relative.startsWith('layout/' + servicePath + '/') ||
    relative === 'layout/' + nodePath ||
    relative === 'layout/' + ripgrepPath ||
    /^addons\/(?:Atd-addon-[a-z0-9.-]+-win32-(?:x64|arm64)\.tar\.gz|addons-win32-(?:x64|arm64)\.lock\.json)$/.test(
      relative,
    )
  );
}

async function entries(directory, { allowSourceLinks = false } = {}) {
  const root = await physicalLayout(directory);
  const names = new Set();
  const result = [];
  for (const file of await filesIn(root)) {
    const segments = path.relative(root, file).split(path.sep);
    if (!segments.every(safeSegment))
      throw new Error('The service component contains an unsafe path.');
    const relative = segments.join('/');
    if (relative === componentReceipt) continue;
    if (!allowedFile(relative))
      throw new Error(`File is outside the unsigned Windows service component: ${relative}.`);
    const folded = relative.toLowerCase();
    const info = await lstat(file);
    if (
      names.has(folded) ||
      !info.isFile() ||
      (!allowSourceLinks && info.nlink !== 1) ||
      path.relative(file, await realpath(file)) !== ''
    ) {
      throw new Error(`The Windows service component contains a link or alias: ${relative}.`);
    }
    names.add(folded);
    result.push({ path: relative, size: info.size, sha256: await sha256(file) });
  }
  if (!result.length) throw new Error('The Windows service component is empty.');
  return result.sort((a, b) => order(a.path, b.path));
}

async function putFiles(files, source, destination) {
  for (const entry of files) {
    const localPath = path.join(...entry.path.split('/'));
    const target = path.join(destination, localPath);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(path.join(source, localPath), target);
  }
}

export async function writeServiceComponent(source, destination, inputs) {
  // Copy out of pnpm's deployment / store. The portable handoff has one file
  // identity per name even if the verified package manager used hard links.
  const files = await entries(source, { allowSourceLinks: true });
  // Reject an invalid producer before creating a destination and check the materialized bytes
  // again there. A failed copy or receipt write must not leave a reusable cache directory.
  await browserPins(describe(source), inputs);
  await mkdir(destination, { recursive: false });
  try {
    await putFiles(files, source, destination);
    if (JSON.stringify(await entries(destination)) !== JSON.stringify(files))
      throw new Error('The unsigned service component changed while being materialized.');
    const pins = await browserPins(describe(destination), inputs);
    const receipt = path.join(destination, componentReceipt);
    await writeFile(receipt, JSON.stringify({ inputs, key: componentKey(inputs), files, pins }), {
      flag: 'wx',
    });
  } catch (error) {
    await rm(destination, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
    throw error;
  }
}

export async function verifyServiceComponent(directory, inputs, expectedDigest) {
  const receiptPath = path.join(await physicalLayout(directory), componentReceipt);
  const info = await lstat(receiptPath);
  if (!info.isFile() || info.nlink !== 1 || info.size > 32 * 1024 * 1024)
    throw new Error('The Windows service component receipt is not a bounded ordinary file.');
  const bytes = await readFile(receiptPath);
  if (expectedDigest && hash(bytes) !== expectedDigest)
    throw new Error(
      'The uploaded Windows service component receipt differs from the producer digest.',
    );
  const receipt = JSON.parse(bytes.toString('utf8'));
  if (
    receipt.key !== componentKey(inputs) ||
    JSON.stringify(receipt.inputs) !== JSON.stringify(inputs)
  )
    throw new Error('The Windows service component source, architecture or toolchain changed.');
  if (JSON.stringify(receipt.files) !== JSON.stringify(await entries(directory)))
    throw new Error('The Windows service component file list, length or digest changed.');
  const pins = await browserPins(describe(directory), inputs);
  if (JSON.stringify(pins) !== JSON.stringify(receipt.pins))
    throw new Error('The Windows service component Node or browser manifest digest changed.');
  return { files: receipt.files, pins, digest: hash(bytes) };
}

export async function restoreServiceComponent(directory, destination, inputs, expectedDigest) {
  if (!/^[a-f0-9]{64}$/.test(expectedDigest ?? ''))
    throw new Error('The exact producer receipt digest is required.');
  const output = await physicalLayout(destination);
  if ((await readdir(output)).length)
    throw new Error(
      'The relocated Windows service component requires an empty physical destination.',
    );
  const { files, pins } = await verifyServiceComponent(directory, inputs, expectedDigest);
  await putFiles(files, directory, output);
  if (
    JSON.stringify(await entries(destination)) !== JSON.stringify(files) ||
    JSON.stringify(await browserPins(describe(destination), inputs)) !== JSON.stringify(pins)
  ) {
    throw new Error('The relocated Windows service component differs from the verified artifact.');
  }
  return pins;
}

async function produce(directory, inputs) {
  const temporary = await mkdtemp(path.join(tmpdir(), 'atd-service-component-'));
  try {
    const { prepareServicePack } = await import('../../scripts/prepare-service-pack.mjs');
    await prepareServicePack({ ...describe(temporary), marketingVersion: inputs.version });
    await writeServiceComponent(temporary, directory, inputs);
  } finally {
    await rm(temporary, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { version: { type: 'string' }, directory: { type: 'string' } },
  });
  const [command] = positionals;
  const inputs = await serviceComponentInputs(values.version);
  if (command === 'key') {
    console.log(componentKey(inputs));
  } else if (command === 'build') {
    await produce(path.resolve(values.directory), inputs);
  } else if (command === 'verify') {
    const { digest } = await verifyServiceComponent(path.resolve(values.directory), inputs);
    console.log(digest);
  } else {
    throw new Error('Use key, build or verify for the Windows service component.');
  }
}
