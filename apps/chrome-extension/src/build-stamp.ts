/**
 * The build stamp: every build of either flavor writes it at the extension's root once everything
 * else is written (`build-plugins.ts`), and the service worker reloads the extension when the
 * stamp on disk names another build than the one it loaded (`background/self-reload.ts`). Atd's
 * shell reads the same file from the copy the Release app bundles and from the folder it keeps for
 * Chrome, so its name and shape are a contract with the shell.
 */
export const BUILD_STAMP_FILE = 'build.json';

export interface BuildStamp {
  /** Distinct for every build. */
  build: string;
}

/** The bounds `hello.build` and `welcome.extensionBuild` allow (`protocol.ts`). */
const MAX_BUILD = 64;

/** Whether `value` is a build a stamp may name. */
export function isBuild(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_BUILD;
}

export function isBuildStamp(value: unknown): value is BuildStamp {
  return typeof value === 'object' && value !== null && isBuild(Reflect.get(value, 'build'));
}
