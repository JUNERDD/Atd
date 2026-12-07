import path from 'node:path';
import { parseArgs } from 'node:util';
import { buildLayout, prepare } from '../packaging/release/build-layout.mjs';
import {
  assetNames,
  bootstrap,
  readJson,
  rehearsalIdPattern,
  releaseSigner,
  releaseVersion,
} from '../packaging/release/identity.mjs';
import { sealPackage } from '../packaging/release/seal.mjs';
import { repo } from '../packaging/release/tools.mjs';
import { verifyPackage } from '../packaging/release/verify.mjs';

const phases = {
  prepare,
  build: buildLayout,
  package: sealPackage,
  verify: verifyPackage,
};

const { values } = parseArgs({
  options: {
    phase: { type: 'string', default: 'build' },
    'work-dir': { type: 'string' },
    version: { type: 'string' },
    unsigned: { type: 'boolean' },
    'no-delta': { type: 'boolean' },
    component: { type: 'string' },
    'component-sha256': { type: 'string' },
    'previous-artifact': { type: 'string' },
  },
});

if (process.platform !== 'win32')
  throw new Error('Build Windows installers on a native Windows runner.');
if (!values['work-dir'])
  throw new Error('Pass an isolated --work-dir for this Windows packaging invocation.');

const phase = values.phase;
const unsigned = values.unsigned;
if (!Object.hasOwn(phases, phase) || (unsigned && ['package', 'verify'].includes(phase)))
  throw new Error('Unsupported Windows packaging phase and signing mode.');

const version =
  values.version ?? (await readJson(path.join(repo, 'apps/windows/package.json'))).version;
const versionInfo = releaseVersion(version);
const arch = process.arch;
const names = assetNames(version, arch);
const work = path.resolve(values['work-dir']);
const layout = path.join(work, 'layout');
const releaseIdentity = unsigned ? null : releaseSigner(process.env);
const rehearsal = process.env.ATD_WINDOWS_REHEARSAL_MIRROR_ID ?? null;
if (
  (rehearsal !== null && !rehearsalIdPattern.test(rehearsal)) ||
  (values['previous-artifact'] && (!rehearsal || values['no-delta'])) ||
  (phase === 'package' && rehearsal && !values['previous-artifact'] && !values['no-delta'])
) {
  throw new Error(
    'An isolated rehearsal must explicitly select its local base artifact or build a full only.',
  );
}

await phases[phase]({
  work,
  layout,
  output: path.join(work, 'release'),
  scratch: path.join(work, 'scratch'),
  addonsDir: path.join(work, 'addons'),
  probe: path.join(work, 'Atd.SigningProbe.exe'),
  bootstrapFile: path.join(layout, bootstrap),
  receiptPath: path.join(work, 'package.json'),
  version,
  versionInfo,
  arch,
  names,
  unsigned,
  releaseIdentity,
  rehearsal,
  verifier: path.join(repo, 'apps/windows/scripts/verify-app.mjs'),
  component: values.component,
  componentSha256: values['component-sha256'],
  noDelta: values['no-delta'],
  previousArtifact: values['previous-artifact'],
});
