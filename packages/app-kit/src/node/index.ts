/**
 * `@atd/app-kit/node`: what the agent service uses to stage, typecheck and build generated apps
 * and agent-written plugins, and to launch runtimes (app backends and plugin runtimes), each
 * inside its own OS sandbox unless the user trusted a plugin's code. App build order:
 * `prepareStaging` → `prepareDependencies` (the declared npm packages, installed by npm in its own
 * sandbox) → `typecheckApp` (non-blocking) and `buildApp` → publish `outDir` as a version →
 * `runtimeSpawnSpec` per start, after `selfCheckSandbox` passed once for the profile's network.
 * Plugin build order (C40 §12): `preparePluginStaging` → `typecheckPlugin` (non-blocking) and
 * `buildPlugin` → the caller assembles and publishes the bundle; `PLUGIN_TEMPLATE_DIR` is the
 * starter. `pruneDependencyCache` keeps the dependency cache within its limits.
 */
export { buildApp, type BuildAppOptions, type BuildResult } from './build.js';
export {
  BUILD_TIMEOUT_MS,
  type BuildError,
  type BuildErrorCode,
  type DependenciesUsed,
} from './builder-run.js';
export {
  buildPlugin,
  PLUGIN_RUNTIME_ENTRY,
  type BuildPluginOptions,
  type BuildPluginResult,
} from './build-plugin.js';
export {
  runtimeSpawnSpec,
  type RuntimeEnv,
  type RuntimeSpawnOptions,
  type RuntimeSpawnSpec,
  type RuntimeTier,
} from './backend.js';
export { SANDBOX_EXEC, type RuntimeNetwork } from './seatbelt.js';
export { pruneDependencyCache, type PruneResult } from './deps/cache.js';
export type { DeclaredDependencies } from './deps/declared.js';
export type { DependencyError, DependencyErrorCode } from './deps/errors.js';
export { MIN_RELEASE_AGE_DAYS, NPM_REGISTRY, npmSelfCheck, type NpmSelfCheck } from './deps/npm.js';
export {
  prepareDependencies,
  type DependencyTree,
  type PrepareDependenciesOptions,
  type PrepareDependenciesResult,
} from './deps/store.js';
export { selfCheckSandbox, type SandboxSelfCheck, type SelfCheckOptions } from './self-check.js';
export {
  MAX_FILE_BYTES,
  MAX_FILES,
  MAX_TOTAL_BYTES,
  prepareStaging,
  type StagedApp,
  type StagingError,
  type StagingErrorCode,
  type StagingResult,
} from './staging.js';
export {
  PLUGIN_RUNTIME_SOURCE,
  preparePluginStaging,
  type PluginStagingResult,
  type StagedPlugin,
} from './staging-plugin.js';
export {
  PLUGIN_TYPECHECK,
  TYPECHECK_TIMEOUT_MS,
  typecheckApp,
  typecheckPlugin,
  type TypecheckDiagnostic,
  type TypecheckOptions,
  type TypecheckPluginOptions,
  type TypecheckResult,
} from './typecheck.js';
export {
  PLUGIN_TEMPLATE_DIR,
  PROVIDED_PACKAGES,
  SERVER_PACKAGES,
  TOOLCHAIN_PACKAGES,
  WEB_PACKAGES,
  loadToolchain,
  type Toolchain,
} from './toolchain.js';

export { prepareWindowsRuntimeData, resolveWindowsSandboxHelper } from './sandbox-windows.js';
export { spawnSandboxChild, type SandboxChild } from './child.js';
export { spawnWindowsUtilityJob } from './windows-utility.js';
