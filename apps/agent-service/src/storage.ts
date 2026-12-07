import { readFile } from 'node:fs/promises';
import { homedir, platform } from 'node:os';
import path from 'node:path';

/**
 * Storage layout owned by the service. Paths below are persisted data and stay
 * stable, so existing data dirs keep loading without a rewrite.
 */
export interface ServicePaths {
  root: string;
  serviceFile: string;
  endpointFile: string;
  lockFile: string;
  tokenFile: string;
  /**
   * The plugin development token (`atd plugin`), rotated every start. It reaches only developer
   * routes, so a harness's sandbox may allow it and `endpoint.json` while denying the rest.
   */
  pluginDevTokenFile: string;
  ledgerFile: string;
  agentDir: string;
  sessionsDir: string;
  tasksDir: string;
  resourcesDir: string;
  /** What the file loader keeps of the documents it converts (file-loader/extraction-paths.ts). */
  extractionsDir: string;
  auditDir: string;
}

export function defaultDataDir(): string {
  const home = homedir();
  const os = platform();
  if (os === 'darwin') return path.join(home, 'Library', 'Application Support', 'AgentService');
  if (os === 'win32') return path.join(process.env.LOCALAPPDATA ?? home, 'AgentService');
  // Every other platform follows the XDG base directory layout.
  return path.join(
    process.env.XDG_DATA_HOME ?? path.join(home, '.local', 'share'),
    'agent-service',
  );
}

/** The data dir of `pnpm dev` and the Debug app, beside the installed app's. */
export function developmentDataDir(): string {
  return path.join(path.dirname(defaultDataDir()), 'AgentService Dev');
}

/**
 * Data-dir priority: explicit AI_AGENT_DATA_DIR wins, then the CLI flag, then
 * the platform user-service directory. Never derived from an isolated HOME.
 */
export function resolveDataDir(options: {
  envDir?: string | undefined;
  flagDir?: string | undefined;
}): string {
  const raw = options.envDir?.trim() || options.flagDir?.trim() || defaultDataDir();
  return path.resolve(raw);
}

/**
 * The product home (`skills`, `agents` and the product-skill records, see service-fs.ts `atdHome`)
 * that belongs with a data dir. AI_ATD_HOME wins; the installed app's default data dir keeps the
 * user-facing `~/.atd`; every other data dir (development, a temporary instance) gets its own
 * `<dataDir>/atd`, so only the installed app reads, writes or seeds `~/.atd`.
 */
export function resolveAtdHome(options: { envHome?: string | undefined; dataDir: string }): string {
  const override = options.envHome?.trim();
  if (override) return path.resolve(override);
  if (profilePath(options.dataDir) === profilePath(defaultDataDir()))
    return path.join(homedir(), '.atd');
  return path.join(path.resolve(options.dataDir), 'atd');
}

function profilePath(file: string): string {
  const resolved = path.resolve(file);
  const os = platform();
  return os === 'win32' || os === 'darwin' ? resolved.toLowerCase() : resolved;
}

/** The service identity recorded in `service.json`; fails when it is missing. */
export async function readServiceId(paths: ServicePaths): Promise<string> {
  const raw = JSON.parse(await readFile(paths.serviceFile, 'utf8')) as { serviceId?: unknown };
  if (typeof raw.serviceId !== 'string' || !raw.serviceId)
    throw new Error('Service identity is missing.');
  return raw.serviceId;
}

export function servicePaths(root: string): ServicePaths {
  return {
    root,
    serviceFile: path.join(root, 'service.json'),
    endpointFile: path.join(root, 'endpoint.json'),
    lockFile: path.join(root, 'service.lock'),
    tokenFile: path.join(root, 'auth', 'token'),
    pluginDevTokenFile: path.join(root, 'auth', 'plugin-dev-token'),
    ledgerFile: path.join(root, 'ledger.json'),
    agentDir: path.join(root, 'agent'),
    sessionsDir: path.join(root, 'agent', 'sessions'),
    tasksDir: path.join(root, 'tasks'),
    resourcesDir: path.join(root, 'resources'),
    extractionsDir: path.join(root, 'extractions'),
    auditDir: path.join(root, 'audit'),
  };
}

/** TODO-owner T3: hosted skill profile, loader options, role snapshots. */
export interface SkillAuthority {
  readonly owner: 'T3';
}

/** TODO-owner T4: single MCP authority, credential transactions, control facade. */
export interface McpAuthority {
  readonly owner: 'T4';
}

/** TODO-owner T5: subagent delegation limits, required service extension. */
export interface SubagentAuthority {
  readonly owner: 'T5';
}
