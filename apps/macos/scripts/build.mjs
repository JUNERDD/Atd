#!/usr/bin/env node
/**
 * The one entry that builds the native app, for Debug (`pnpm --filter @atd/macos build`, which
 * `pnpm dev` runs) and Release (`build:release`, after `bundle` staged the service pack):
 *
 *   node scripts/build.mjs --configuration <Debug|Release> [--arch <arm64|x64>]
 *     [--marketing-version <v>] [--build-version <v>] [--timing-summary] [--dry-run]
 *     [--native-component]
 *
 * It regenerates the Xcode project with XcodeGen and runs xcodebuild into
 * DerivedData/Build/Products/<Configuration>/Atd.app. The checked-in Package.resolved is copied into
 * the generated workspace and xcodebuild may use only the versions it pins, so the app builds with
 * exactly the transitive Swift package versions `swift build` and the tests use. A Release
 * --native-component build produces an ad hoc shell for later embedding and distribution signing
 * by release/assemble-components.mjs.
 *
 * The app is built for the host's native architecture only: the service pack staged beside it
 * (Node, the native addons and the app toolchain) comes from this host's install, so an app for
 * another architecture would embed code it cannot run. `--arch` therefore only confirms the
 * target, and a mismatch fails; with `--dry-run` it prints the xcodebuild invocation for that
 * architecture without running anything, which is how the x64 mapping is inspected on an arm64
 * host. The native architecture is read from `hw.optional.arm64`, which stays 1 under Rosetta.
 *
 * x64 builds read their Sparkle feed from the x64 appcast (`ATD_SPARKLE_FEED_URL`); every build
 * keeps `ATD_SPARKLE_ARM64_FEED_URL` from project.yml, the feed a Rosetta process moves to.
 * `--marketing-version` and `--build-version` override MARKETING_VERSION and
 * CURRENT_PROJECT_VERSION for release candidates; Sparkle compares the build version and stops
 * at a `-`, so a build version must not contain one. Without `--build-version`, a marketing
 * version with a dash (the flag's, or project.yml's for a Release build) gives the build version
 * without its dashes, as the release workflows derive it.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { MACHO_ARCHS, nativeHostArch } from './arch.mjs';
import { invalidateDevBuild } from './dev-cache.mjs';
import { configureSigning } from './signing/config.mjs';
import { signApp } from './signing/sign-app.mjs';
import { checkUpgradeCompatibility } from './signing/upgrade-compat.mjs';
import { configureDevelopmentSigning } from './development-signing.mjs';

const packageRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const X64_FEED_URL = 'https://downloads.atd.best/appcast-x64.xml';
const CONFIGURATIONS = ['Debug', 'Release'];

function fail(message) {
  process.stderr.write(`build: ${message}\n`);
  process.exit(1);
}

function hostArch() {
  try {
    return nativeHostArch();
  } catch (error) {
    fail(error.message);
  }
}

function readOptions() {
  let parsed;
  try {
    parsed = parseArgs({
      options: {
        configuration: { type: 'string' },
        arch: { type: 'string' },
        'marketing-version': { type: 'string' },
        'build-version': { type: 'string' },
        'timing-summary': { type: 'boolean', default: false },
        'native-component': { type: 'boolean', default: false },
        'dry-run': { type: 'boolean', default: false },
      },
      strict: true,
    }).values;
  } catch (error) {
    fail(error.message);
  }
  const configuration = parsed.configuration;
  if (!CONFIGURATIONS.includes(configuration))
    fail(
      `--configuration must be ${CONFIGURATIONS.join(' or ')}, not ${configuration ?? '(none)'}.`,
    );
  if (parsed.arch !== undefined && !(parsed.arch in MACHO_ARCHS))
    fail(`--arch must be arm64 or x64, not ${parsed.arch}.`);
  if (parsed['native-component'] && configuration !== 'Release')
    fail('--native-component requires --configuration Release.');
  const marketingVersion = parsed['marketing-version'];
  const buildVersion = parsed['build-version'];
  for (const [flag, value] of [
    ['--marketing-version', marketingVersion],
    ['--build-version', buildVersion],
  ]) {
    if (value !== undefined && !/^\S+$/.test(value)) fail(`${flag} must be a non-empty version.`);
  }
  if (buildVersion?.includes('-'))
    fail(`--build-version ${buildVersion} contains '-', where Sparkle stops comparing versions.`);
  // CURRENT_PROJECT_VERSION defaults to $(MARKETING_VERSION), so the rule holds for it too: like
  // the release workflows, a release candidate's marketing version (project.yml's for a Release
  // build) yields its build version without the dashes, 0.13.0-rc.1 giving 0.13.0rc.1.
  const marketing =
    marketingVersion ?? (configuration === 'Release' ? projectMarketingVersion() : undefined);
  return {
    configuration,
    arch: parsed.arch,
    marketingVersion,
    buildVersion:
      buildVersion ?? (marketing?.includes('-') ? marketing.replaceAll('-', '') : undefined),
    timingSummary: parsed['timing-summary'],
    nativeComponent: parsed['native-component'],
    dryRun: parsed['dry-run'],
  };
}

/** MARKETING_VERSION as project.yml sets it. */
function projectMarketingVersion() {
  const project = readFileSync(path.join(packageRoot, 'project.yml'), 'utf8');
  const version = project.match(/^\s*MARKETING_VERSION:\s*(\S+)\s*$/m)?.[1];
  if (version === undefined) fail('project.yml sets no MARKETING_VERSION.');
  return version;
}

/** The xcodebuild arguments for one configuration and architecture. */
function xcodebuildArgs({
  configuration,
  arch,
  marketingVersion,
  buildVersion,
  timingSummary,
  nativeComponent,
}) {
  const xcodeArch = MACHO_ARCHS[arch];
  return [
    '-project',
    'AI.xcodeproj',
    '-scheme',
    'AI',
    '-configuration',
    configuration,
    '-destination',
    `platform=macOS,arch=${xcodeArch}`,
    '-derivedDataPath',
    'DerivedData',
    // Timing runs retain the compiler tasks as well as their summary, without logging script env.
    ...(timingSummary ? ['-showBuildTimingSummary', '-hideShellScriptEnvironment'] : ['-quiet']),
    '-onlyUsePackageVersionsFromResolvedFile',
    // Also covers the AIMac package targets, whose Release builds otherwise include both slices.
    `ARCHS=${xcodeArch}`,
    ...(nativeComponent
      ? [
          'ATD_NATIVE_COMPONENT=YES',
          'CODE_SIGN_IDENTITY=-',
          'CODE_SIGN_KEYCHAIN=',
          'DEVELOPMENT_TEAM=',
        ]
      : []),
    ...(arch === 'x64' ? [`ATD_SPARKLE_FEED_URL=${X64_FEED_URL}`] : []),
    ...(marketingVersion === undefined ? [] : [`MARKETING_VERSION=${marketingVersion}`]),
    ...(buildVersion === undefined ? [] : [`CURRENT_PROJECT_VERSION=${buildVersion}`]),
    'build',
  ];
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: packageRoot, stdio: 'inherit' });
  if (result.error) fail(`could not run ${command}: ${result.error.message}`);
  if (result.status !== 0) process.exit(result.status ?? 1);
}

/** Copies Package.resolved to where Xcode reads the workspace's package pins. */
function pinPackages() {
  const pins = path.join(
    packageRoot,
    'AI.xcodeproj',
    'project.xcworkspace',
    'xcshareddata',
    'swiftpm',
  );
  const source = path.join(packageRoot, 'Package.resolved');
  const target = path.join(pins, 'Package.resolved');
  if (existsSync(target) && readFileSync(source).equals(readFileSync(target))) return;
  mkdirSync(pins, { recursive: true });
  copyFileSync(source, target);
}

/** Removes leftover `.cstemp` files from interrupted codesign runs so Xcode can re-sign cleanly. */
function removeSigningTemporaries(configuration) {
  const products = path.join(packageRoot, 'DerivedData', 'Build', 'Products', configuration);
  if (!existsSync(products)) return;
  for (const entry of readdirSync(products, { withFileTypes: true, recursive: true })) {
    if (entry.isFile() && entry.name.endsWith('.cstemp')) {
      rmSync(path.join(entry.parentPath, entry.name), { force: true });
    }
  }
}

const options = readOptions();
const native = hostArch();
const arch = options.arch ?? native;
const args = xcodebuildArgs({ ...options, arch });
if (options.dryRun) {
  process.stdout.write(`${JSON.stringify(['xcodebuild', ...args])}\n`);
  if (arch !== native)
    process.stdout.write(
      `note: this host builds ${native} natively; a real ${arch} build would refuse to run here.\n`,
    );
  process.exit(0);
}
if (arch !== native)
  fail(`--arch ${arch} does not match this host's native ${native}; build on an ${arch} Mac.`);
const completeRelease = options.configuration === 'Release' && !options.nativeComponent;
const releaseSigning = completeRelease ? configureSigning('Release') : null;
// Every real Debug build registers DerivedData, even if Xcode leaves the bundle unchanged.
// Only the dev supervisor can issue a new receipt after validating and installing that build.
if (options.configuration === 'Debug') {
  const preverified =
    process.env.AI_DEV_SIGNING_VERIFIED === '1' &&
    (process.env.AI_CODE_SIGN_IDENTITY === '-' ||
      /^[A-F0-9]{40}$/.test(process.env.AI_CODE_SIGN_IDENTITY ?? ''));
  if (!preverified) {
    try {
      configureDevelopmentSigning();
    } catch (error) {
      fail(error.message);
    }
  }
  invalidateDevBuild(packageRoot);
}
const projectFile = path.join(packageRoot, 'AI.xcodeproj/project.pbxproj');
const infoPlist = path.join(packageRoot, 'App/Info.plist');
const xcodegenArgs = ['generate', '--quiet'];
if (options.configuration === 'Debug' && existsSync(projectFile) && existsSync(infoPlist)) {
  xcodegenArgs.push('--use-cache', '--cache-path', 'DerivedData/xcodegen-cache');
}
run('xcodegen', xcodegenArgs);
pinPackages();
removeSigningTemporaries(options.configuration);
run('xcodebuild', args);

if (completeRelease) {
  const app = path.join(packageRoot, 'DerivedData/Build/Products/Release/Atd.app');
  checkUpgradeCompatibility(app);
  if (releaseSigning) await signApp(app, releaseSigning);
}
