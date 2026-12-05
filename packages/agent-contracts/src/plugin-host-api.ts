/**
 * The plugin host API version this build of Atd implements (C4). plugin-kit checks a plugin's
 * `engines.atd` range against it with `semver.satisfies`: a plugin whose range rejects it reports
 * `engine-mismatch` and cannot be turned on. Raise the minor version when the host adds API a
 * plugin may rely on, and the major version when it removes or changes any.
 */
export const ATD_HOST_API_VERSION = '1.0.0';
