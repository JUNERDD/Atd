import satisfies from 'semver/functions/satisfies.js';
import validRange from 'semver/ranges/valid.js';
import type { NormalizedPlugin } from '../model/manifest.js';
import type { EngineCheck } from '../model/records.js';

/**
 * `engines.atd` against the host API version (C4), which the host passes in; the kit never knows
 * it. A plugin without the range is compatible; an invalid range never is. Prereleases of the
 * host satisfy a range only when the range names a prerelease, as semver defines.
 */
export function checkEngine(
  plugin: NormalizedPlugin,
  hostApiVersion: string,
): EngineCheck | undefined {
  const required = plugin.atd?.engines?.atd;
  if (required === undefined) return undefined;
  const compatible = validRange(required) !== null && satisfies(hostApiVersion, required);
  return { required, compatible };
}

/** The `engine-mismatch` message for an incompatible check. */
export function engineMismatchMessage(check: EngineCheck, hostApiVersion: string): string {
  return `This plugin needs Atd ${check.required}; this version provides ${hostApiVersion}. It cannot be turned on.`;
}
