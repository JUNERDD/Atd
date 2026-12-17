#!/usr/bin/env node
// Use "pnpm run doctor". Plain "pnpm doctor" is pnpm's own diagnostic command.
// Keep the direct "node scripts/doctor.mjs" entry usable before pnpm install.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nodeSatisfiesEngines } from '../apps/macos/scripts/service-pack/node-release.mjs';
import { baselineXcode, compatibilityXcode, hostedFallbackXcode } from './xcode.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (name) => readFileSync(join(root, name), 'utf8').trim();
const { packageManager, engines } = JSON.parse(read('package.json'));
const nodePin = read('.node-version');
let failures = 0;

function check(label, passed, fix, optional = false) {
  const status = passed ? 'OK' : optional ? 'WARN' : 'FAIL';
  console.log(`[${status}] ${label}`);
  if (!passed) {
    console.log(`       ${fix}`);
    if (!optional) failures++;
  }
}

// Probe the tools the dev scripts will actually use, without provisioning them.
function probe(command, ...args) {
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    timeout: 10_000,
    env: {
      ...process.env,
      COREPACK_ENABLE_NETWORK: '0',
      PNPM_CONFIG_OFFLINE: 'true',
      RUSTUP_AUTO_INSTALL: '0',
    },
  });
  return result.status === 0 ? result.stdout.trim() : null;
}

function checkWorkspace() {
  const node = process.versions.node;
  check(
    `Node.js ${node} (requires ${engines.node}, CI uses ${nodePin})`,
    nodeSatisfiesEngines(node, engines.node),
    `Install Node.js ${nodePin} from .node-version and retry.`,
  );
  const pnpm = probe('pnpm', '--version');
  check(
    `pnpm ${pnpm || 'unavailable'} (requires ${packageManager})`,
    `pnpm@${pnpm}` === packageManager,
    `Install ${packageManager} or enable Corepack and run pnpm --version in the repository root.`,
  );

  // These entry points distinguish a full workspace install from CI's filtered Swift install.
  const missing = [
    ['.', 'turbo'],
    ['.', 'typescript'],
    ['apps/desktop', 'vite'],
    ['apps/agent-service', '@earendil-works/pi-coding-agent'],
    ['packages/file-index', '@napi-rs/cli'],
  ].filter(([dir, name]) => !existsSync(join(root, dir, 'node_modules', name, 'package.json')));
  check(
    'Development dependencies',
    missing.length === 0,
    `Missing ${missing.map(([, name]) => name).join(', ')}. Run pnpm install --frozen-lockfile at the repository root.`,
  );
}

function checkXcode() {
  const xcode = probe('xcodebuild', '-version')?.match(/^Xcode (\S+)/m)?.[1];
  const fallback = xcode === hostedFallbackXcode;
  check(
    `Xcode ${xcode ?? 'unavailable'} (baseline ${baselineXcode}, compatible ${compatibilityXcode})`,
    xcode === baselineXcode || xcode === compatibilityXcode,
    fallback
      ? 'This is the temporary hosted CI fallback. Prefer a supported Xcode for local development.'
      : 'Select a supported Xcode in Xcode Settings > Locations > Command Line Tools. Check DEVELOPER_DIR for overrides.',
    fallback,
  );
  if (xcode) {
    check(
      'Xcode first launch',
      probe('xcodebuild', '-checkFirstLaunchStatus') !== null,
      'Open the selected Xcode and finish installing its required components.',
    );
    const sdk = probe('xcrun', '--sdk', 'macosx', '--show-sdk-version');
    const swift = probe('swift', '--version')?.match(/Swift version (\S+)/)?.[1];
    check(
      `macOS SDK ${sdk || 'unavailable'}, Swift ${swift ?? 'unavailable'}`,
      sdk && swift && probe('swift', 'format', '--version'),
      'Install the full Xcode toolchain including the macOS SDK and swift format.',
    );
  }
  const generator = probe('xcodegen', '--version')?.replace(/^Version:\s*/, '');
  check(
    `XcodeGen ${generator || 'unavailable'}`,
    generator,
    'Install XcodeGen (brew install xcodegen).',
  );
  const lint = probe('swiftlint', 'version');
  check(
    `SwiftLint ${lint || 'unavailable'}`,
    lint,
    'Install SwiftLint for pnpm check:swift (brew install swiftlint).',
    true,
  );
}

function checkRust() {
  const channel = read('rust-toolchain.toml').match(/^channel\s*=\s*"([^"]+)"/m)?.[1];
  if (!channel) throw new Error('Missing channel in rust-toolchain.toml.');
  const rustc = probe('rustc', '--version')?.split(' ')[1];
  const cargo = probe('cargo', '--version')?.split(' ')[1];
  check(
    `rustc ${rustc ?? 'unavailable'}, cargo ${cargo ?? 'unavailable'} (requires ${channel})`,
    rustc === channel && cargo === channel,
    'Install rustup, run rustup toolchain install in the repository root and check PATH and RUSTUP_TOOLCHAIN.',
  );
  // The Node addon must match the running Node, including x64 Node under Rosetta.
  if (!rustc) return;
  const target = { arm64: 'aarch64-apple-darwin', x64: 'x86_64-apple-darwin' }[process.arch];
  const lib = target && probe('rustc', '--print', 'target-libdir', '--target', target);
  check(
    `Rust target for Node ${process.arch}`,
    lib && existsSync(lib),
    target ? `Run rustup target add ${target}.` : 'Use arm64 or x64 Node.js on macOS.',
  );
}

const platform =
  process.platform === 'darwin'
    ? `macOS ${probe('sw_vers', '-productVersion') ?? ''}`
    : process.platform;
console.log(`Atd development environment (${platform} ${process.arch})`);
checkWorkspace();
if (process.platform === 'darwin') {
  checkXcode();
  checkRust();
} else {
  console.log('[SKIP] The native app needs macOS. Only workspace prerequisites were checked.');
}
if (failures) {
  console.error(`Atd found ${failures} blocking issue(s). Resolve them and rerun pnpm run doctor.`);
  process.exitCode = 1;
} else {
  console.log('All required checks passed.');
}
