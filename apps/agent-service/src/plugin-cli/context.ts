import { ATD_HOST_API_VERSION } from '@atd/agent-contracts';
import { readBuildId } from '../config.js';
import { defaultDataDir, developmentDataDir, resolveDataDir } from '../storage.js';
import { CliError, EXIT } from './output.js';

/**
 * Which Atd the CLI belongs to. The launcher in Atd.app passes the profile its build has baked in
 * (`installed` from a Release app, `development` from a Debug one) in `ATD_CLI_PROFILE`; run from
 * the repository without it, the CLI means the installed app. `AI_AGENT_DATA_DIR` wins over both,
 * as it does for the service.
 */

export const PROFILE_ENV = 'ATD_CLI_PROFILE';

export function cliDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const profile = env[PROFILE_ENV]?.trim() || 'installed';
  if (profile !== 'installed' && profile !== 'development')
    throw new CliError(`${PROFILE_ENV} must be installed or development.`, EXIT.usage);
  return resolveDataDir({
    envDir: env.AI_AGENT_DATA_DIR,
    flagDir: profile === 'development' ? developmentDataDir() : defaultDataDir(),
  });
}

/**
 * The build this CLI ships with: a packaged build's id (`build-info.json`), absent in development
 * builds, which are told apart by the host API version instead.
 */
export interface CliBuild {
  buildId?: string;
  /** What the type snapshot records: the build id, or `host-api-<version>`. */
  stamp: string;
}

let cached: Promise<CliBuild> | undefined;

export function cliBuild(): Promise<CliBuild> {
  cached ??= readBuildId().then((buildId) =>
    buildId === undefined
      ? { stamp: `host-api-${ATD_HOST_API_VERSION}` }
      : { buildId, stamp: buildId },
  );
  return cached;
}
