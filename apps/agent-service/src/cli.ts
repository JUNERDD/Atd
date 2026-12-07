#!/usr/bin/env node
/**
 * Agent service CLI: foreground `serve`, plus `status` and `stop` against the
 * dataDir endpoint file.
 */
import '@atd/app-kit/windows-broker';
import path from 'node:path';
import { errorMessage } from '@atd/agent-contracts';
import { approveMcp, approvePluginTrust } from './cli-approve.js';
import { acquireLock, prepareServe, readEndpoint, readLocalToken, releaseLock } from './config.js';
import { createService } from './index.js';
import { createLogger } from './logging.js';
import { applyLoginShellPath } from './login-shell-path.js';
import { createSystemProxy } from './network/system-proxy.js';
import { assertSupportedNode, readServiceManifest } from './node-runtime.js';
import {
  developmentDataDir,
  resolveAtdHome,
  resolveDataDir,
  readServiceId,
  servicePaths,
  type ServicePaths,
} from './storage.js';
import { installedProfile } from './development/plan.js';
import { scrubPersonalPaths } from './diagnostics/scrub-paths.js';

const RENDERER_PORT = 5181;

interface Flags {
  dataDir?: string;
  host?: string;
  port?: number;
  tier?: 'manual' | 'auto' | 'always';
  loginShellPath?: boolean;
  development?: boolean;
}

function parseFlags(argv: string[]): Flags {
  const flags: Flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? '';
    // The value of a valued flag; a flag missing its value falls through to "Unknown argument".
    const value = argv[index + 1];
    if (arg === '--login-shell-path') flags.loginShellPath = true;
    else if (arg === '--development') flags.development = true;
    else if (!value) throw new Error(`Unknown argument: ${arg}`);
    else {
      index += 1;
      if (arg === '--dataDir') flags.dataDir = value;
      else if (arg === '--host') flags.host = value;
      else if (arg === '--port') flags.port = Number(value);
      else if (arg === '--tier') {
        if (value !== 'manual' && value !== 'auto' && value !== 'always')
          throw new Error('--tier must be manual, auto or always.');
        flags.tier = value;
      } else throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return flags;
}

function usage(): string {
  const { version, engines } = readServiceManifest();
  return [
    `agent-service ${version}`,
    '',
    'Usage: node dist/cli.js <command> [flags]',
    '',
    '  serve [--dataDir <dir>] [--host 127.0.0.1] [--port 0] [--tier auto] [--login-shell-path] [--development]',
    '  status [--dataDir <dir>]',
    '  stop [--dataDir <dir>]',
    '  recover-windows-vault [--dataDir <dir>]   Back up a vault whose OS master key was lost',
    '  approve mcp <serverId> [--dataDir <dir>]',
    '  approve plugin-trust <pluginId> [--dataDir <dir>]',
    '',
    '  --help, -h       Show this help',
    '  --version, -v    Print version and Node requirement',
    '',
    `Requires Node.js ${engines} on PATH (workspace toolchain; covers Pi 1.0.0`,
    '≥22.19.0); there is no auto-download.',
    'AI_AGENT_DATA_DIR overrides --dataDir.',
    "approve shows what an MCP server would launch, or what trusting a plugin's runtime allows,",
    "and asks for the approval: in Atd's own confirmation while the app is connected, otherwise",
    'with a y typed on an interactive terminal; without either it approves nothing.',
    '--login-shell-path makes serve adopt the login shell PATH before it starts',
    '(for launchers with a minimal GUI PATH; off by default).',
    'Default host is loopback; --port 0',
    'lets the OS assign a port (never 5181). Runs without a saved provider',
    'connection use AI_AGENT_TEMP_API_KEY (+PROVIDER/MODEL/BASE_URL), never stored.',
  ].join('\n');
}

async function serve(flags: Flags, onLockAcquired: (paths: ServicePaths) => void): Promise<void> {
  const initializeStarted = performance.now();
  const log = createLogger(process.env.AI_AGENT_LOG_LEVEL === 'debug' ? 'debug' : 'info');
  const systemProxy = await createSystemProxy(log);
  if (flags.port === RENDERER_PORT)
    throw new Error(`Port ${RENDERER_PORT} belongs to the renderer preview; choose another port.`);
  if (
    flags.host &&
    flags.host !== '127.0.0.1' &&
    flags.host !== '::1' &&
    flags.host !== 'localhost'
  )
    throw new Error('Only loopback hosts are supported in T1.');
  // Before anything reads PATH: MCP stdio servers, ripgrep and tool runs use process.env.PATH.
  if (flags.loginShellPath) await applyLoginShellPath(log);
  const config = await prepareServe({
    flagDir: locate(flags),
    host: flags.host,
    port: flags.port,
  });
  onLockAcquired(config.paths);
  // `atdHome()` reads this on every call, and the processes the service starts inherit it.
  process.env.AI_ATD_HOME = resolveAtdHome({
    envHome: process.env.AI_ATD_HOME,
    dataDir: config.paths.root,
  });
  // SIGINT, SIGTERM and `POST /v1/admin/shutdown` all end here. The exit is
  // what ends the process once the service has stopped; nothing else would.
  // Exit joins libuv's thread pool, so a pool thread stuck in a blocking call
  // holds the process past "stopped"; the supervisor kills it then.
  const shutdown = (trigger = 'shutdown request') => {
    const started = performance.now();
    log.info('Stopping the agent service.', { trigger });
    void handle
      .stop()
      .then(() => {
        log.info('Agent service stopped.', { elapsedMs: Math.round(performance.now() - started) });
        process.exit(0);
      })
      .catch((error: unknown) => {
        log.error('Shutdown failed.', { error: errorMessage(error) });
        process.exit(1);
      });
  };
  const handle = await createService(config, {
    systemProxy,
    tier: flags.tier,
    development: flags.development ? installedProfile() : undefined,
    onShutdownRequest: shutdown,
  });
  const { url, port } = await handle.start();
  log.info('Agent service ready.', {
    ...(flags.development
      ? {
          startupMs: Math.round(performance.now()),
          initializeMs: Math.round(performance.now() - initializeStarted),
        }
      : {}),
    serviceId: config.serviceId,
    epoch: config.epoch,
    port,
    dataDir: config.paths.root,
    atdHome: process.env.AI_ATD_HOME,
    recovery: handle.report,
  });
  // Machine-readable readiness line for supervisors and the T1 proof harness.
  process.stdout.write(
    `AGENT_SERVICE_READY url=${url} serviceId=${config.serviceId} epoch=${config.epoch}\n`,
  );
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  await new Promise(() => undefined);
}

function locate(flags: Flags): string {
  return resolveDataDir({
    envDir: process.env.AI_AGENT_DATA_DIR,
    flagDir: flags.dataDir?.trim() || (flags.development ? developmentDataDir() : undefined),
  });
}

async function status(flags: Flags): Promise<void> {
  const dataDir = path.resolve(locate(flags));
  const endpoint = await readEndpoint(dataDir);
  if (!endpoint) throw new Error(`No endpoint metadata in ${dataDir}; is the service running?`);
  const token = await readLocalToken(dataDir, endpoint.serviceId);
  if (!token) throw new Error('Local service token is missing.');
  const response = await fetch(`${endpoint.url}/v1/status`, {
    redirect: 'error',
    headers: { authorization: `Bearer ${token}` },
  });
  const json: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`Status failed with HTTP ${response.status}.`);
  process.stdout.write(`${JSON.stringify(json, null, 2)}\n`);
}

async function stop(flags: Flags): Promise<void> {
  const dataDir = path.resolve(locate(flags));
  const endpoint = await readEndpoint(dataDir);
  if (!endpoint) {
    process.stdout.write('Service is not running (no endpoint metadata).\n');
    return;
  }
  const token = await readLocalToken(dataDir, endpoint.serviceId);
  if (!token) throw new Error('Local service token is missing.');
  const response = await fetch(`${endpoint.url}/v1/admin/shutdown`, {
    redirect: 'error',
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
  }).catch(() => null);
  if (!response || !response.ok)
    throw new Error('Shutdown request failed; the service may already be gone.');
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const live = await readEndpoint(dataDir);
    if (!live) break;
    try {
      process.kill(live.pid, 0);
    } catch {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  process.stdout.write('Stop requested; endpoint cleared.\n');
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h') || argv[0] === 'help') {
    process.stdout.write(`${usage()}\n`);
    process.exit(0);
  }
  if (argv.includes('--version') || argv.includes('-v') || argv[0] === 'version') {
    const { version, engines } = readServiceManifest();
    process.stdout.write(`agent-service ${version}\nNode.js ${engines}\n`);
    process.exit(0);
  }
  const [command, ...rest] = argv;
  let acquiredPaths: ServicePaths | undefined;
  try {
    assertSupportedNode();
    // `approve` takes two positionals before its flags: `approve <kind> <id>`.
    const positionals = command === 'approve' ? rest.splice(0, 2) : [];
    const flags = parseFlags(rest);
    switch (command) {
      case 'serve':
        await serve(flags, (paths) => {
          acquiredPaths = paths;
        });
        break;
      case 'status':
        await status(flags);
        break;
      case 'stop':
        await stop(flags);
        break;
      case 'recover-windows-vault': {
        if (process.platform !== 'win32')
          throw new Error('Windows vault recovery requires Windows.');
        const paths = servicePaths(path.resolve(locate(flags)));
        const { checkWindowsDataRoot } = await import('./windows-storage.js');
        await checkWindowsDataRoot(paths.root);
        const { recoverLostWindowsVault } = await import('./credentials/keyring-windows.js');
        await acquireLock(paths);
        try {
          const backup = await recoverLostWindowsVault(await readServiceId(paths), paths.root);
          process.stdout.write(`Encrypted vault backed up at ${backup}.\n`);
          process.stdout.write(
            'Before signing in, recover any other data directory copied from this profile that lost the same master key. Then sign in to affected providers and MCP servers again and re-enter their credentials and plugin secrets.\n',
          );
        } finally {
          await releaseLock(paths);
        }
        break;
      }
      case 'approve': {
        const [kind, id] = positionals;
        if (kind === 'mcp' && id) await approveMcp(path.resolve(locate(flags)), id);
        else if (kind === 'plugin-trust' && id)
          await approvePluginTrust(path.resolve(locate(flags)), id);
        else throw new Error('Usage: approve mcp <serverId> | approve plugin-trust <pluginId>');
        break;
      }
      case undefined:
      default:
        process.stdout.write(`${usage()}\n`);
        process.exit(command === undefined ? 0 : 1);
    }
  } catch (error) {
    process.stderr.write(`${scrubPersonalPaths(errorMessage(error))}\n`);
    if (acquiredPaths) await releaseLock(acquiredPaths).catch(() => undefined);
    process.exit(1);
  }
}

void main();
