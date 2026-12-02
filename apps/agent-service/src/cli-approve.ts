import { createInterface } from 'node:readline/promises';
import {
  ErrorEnvelopeSchema,
  McpLaunchApprovalDetailsSchema,
  McpLaunchApproveResponseSchema,
  parse,
  PluginRuntimeStatusSchema,
  PluginTrustDetailsSchema,
  type McpLaunchApprovalDetails,
  type McpLaunchApproveRequest,
  type PluginTrustDetails,
  type PluginTrustRequest,
} from '@atd/agent-contracts';
import { readEndpoint, readLocalToken } from './config.js';

/**
 * `agent-service approve mcp <serverId>`: the terminal counterpart of the shell's native
 * confirmation. It asks the running service (main token, shell-only routes) for what approving
 * would allow, shows it, and approves only after a `y` typed on a terminal, or with `--yes`. The
 * service recomputes the fingerprint, so a server that changes in between is refused.
 */
export async function approveMcp(
  dataDir: string,
  serverId: string,
  options: { yes: boolean },
): Promise<void> {
  const { url, token } = await service(dataDir, options);
  const base = `${url}/v1/admin/approvals/mcp`;
  const details = parse(
    McpLaunchApprovalDetailsSchema,
    await call(`${base}/${encodeURIComponent(serverId)}`, token),
  );
  process.stdout.write(describe(details));
  if (details.state === 'approved') {
    process.stdout.write('It is already approved as it stands.\n');
    return;
  }
  if (!options.yes && !(await confirm(`Allow ${JSON.stringify(serverId)} to launch? [y/N] `))) {
    process.stdout.write('Not approved.\n');
    process.exitCode = 1;
    return;
  }
  const body: McpLaunchApproveRequest = {
    serverId,
    fingerprint: details.fingerprint,
    via: 'cli',
  };
  const { approval } = parse(McpLaunchApproveResponseSchema, await call(base, token, body));
  process.stdout.write(`Approved ${JSON.stringify(serverId)} at ${approval.approvedAt}.\n`);
}

/**
 * `agent-service approve plugin-trust <pluginId>`: trusts a plugin runtime from the terminal, as
 * the shell's native dialog does (`via: 'cli'`). It shows what trusting allows and sends back the
 * content hash it showed, so code that changes in between is refused (409).
 */
export async function approvePluginTrust(
  dataDir: string,
  pluginId: string,
  options: { yes: boolean },
): Promise<void> {
  const { url, token } = await service(dataDir, options);
  const base = `${url}/v1/admin/approvals/plugin-trust`;
  const details = parse(
    PluginTrustDetailsSchema,
    await call(`${base}/${encodeURIComponent(pluginId)}`, token),
  );
  process.stdout.write(describeTrust(details));
  if (details.state === 'notEligible') throw new Error('This plugin cannot be trusted.');
  if (details.state === 'trusted') {
    process.stdout.write('It is already trusted as it stands.\n');
    return;
  }
  const question = `Run ${JSON.stringify(pluginId)} without the sandbox? [y/N] `;
  if (!options.yes && !(await confirm(question))) {
    process.stdout.write('Not trusted.\n');
    process.exitCode = 1;
    return;
  }
  const body: PluginTrustRequest = {
    pluginId,
    runtimeContentHash: details.runtimeContentHash,
    via: 'cli',
  };
  const status = parse(PluginRuntimeStatusSchema, await call(base, token, body));
  process.stdout.write(
    `Trusted ${JSON.stringify(status.pluginId)}; its runtime now runs trusted.\n`,
  );
}

/** The running service's address and main token; refuses without a way to confirm. */
async function service(
  dataDir: string,
  options: { yes: boolean },
): Promise<{ url: string; token: string }> {
  if (!options.yes && !process.stdin.isTTY)
    throw new Error('Approval needs a terminal to confirm on; pass --yes to approve without one.');
  const endpoint = await readEndpoint(dataDir);
  if (!endpoint) throw new Error(`No endpoint metadata in ${dataDir}; is the service running?`);
  const token = await readLocalToken(dataDir);
  if (!token) throw new Error('Local service token is missing.');
  return { url: endpoint.url, token };
}

/** The trust details as terminal lines, values JSON-quoted like `describe`. */
function describeTrust(details: PluginTrustDetails): string {
  const q = (value: string) => JSON.stringify(value);
  const version = details.version ? ` ${q(details.version)}` : '';
  return `${[
    `Plugin ${q(details.name)}${version} (${details.source}): ${details.state}`,
    ...(details.location ? [`  Folder: ${q(details.location)}`] : []),
    `  Revision: ${details.revision}`,
    `  Entry: ${q(details.entry)}`,
    '  Trusted, it runs with your permissions: network, child processes and your files.',
  ].join('\n')}\n`;
}

async function call(
  url: string,
  token: string,
  body?: McpLaunchApproveRequest | PluginTrustRequest,
): Promise<unknown> {
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: {
      authorization: `Bearer ${token}`,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json: unknown = await response.json().catch(() => null);
  if (response.ok) return json;
  let message = `The service answered HTTP ${response.status}.`;
  try {
    const { error } = parse(ErrorEnvelopeSchema, json);
    message = `${error.message} (${error.code})`;
  } catch {
    // Not an error envelope: the status line says enough.
  }
  throw new Error(message);
}

async function confirm(question: string): Promise<boolean> {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^(y|yes)$/i.test((await terminal.question(question)).trim());
  } finally {
    terminal.close();
  }
}

/**
 * The details as terminal lines. Every value that came from a server's configuration is printed
 * JSON-quoted, so control characters and escape sequences in it cannot redraw the prompt.
 */
function describe(details: McpLaunchApprovalDetails): string {
  const q = (value: string) => JSON.stringify(value);
  const lines = [
    `MCP server ${q(details.serverId)} (${details.layer}, ${details.kind}): ${details.state}`,
  ];
  if (details.plugin) {
    const { name, version, source, revision } = details.plugin;
    lines.push(`  Plugin: ${q(name)}${version ? ` ${q(version)}` : ''} from ${q(source)}`);
    lines.push(`  Plugin revision: ${revision}`);
  }
  if (details.stdio) {
    const { command, resolvedCommand, args, cwd, inheritEnv, env } = details.stdio;
    lines.push(`  Command: ${q(command)}`, `  Runs: ${q(resolvedCommand)}`);
    lines.push(`  Arguments: ${JSON.stringify(args)}`, `  Working directory: ${q(cwd)}`);
    lines.push(`  Inherits the service environment: ${inheritEnv ? 'yes' : 'no'}`);
    for (const entry of env)
      lines.push(
        `  Env ${q(entry.key)}: ${entry.length} characters${entry.risky ? ' (changes what the runtime loads)' : ''}`,
      );
  }
  if (details.http) {
    const { url, urlReadsEnv, tokenEnv, headers, envReferences } = details.http;
    lines.push(`  URL: ${q(url)}${urlReadsEnv ? ' (reads service env vars)' : ''}`);
    if (tokenEnv) lines.push(`  Bearer token from service env var: ${q(tokenEnv)}`);
    for (const header of headers)
      lines.push(`  Header ${q(header.key)}${header.readsEnv ? ': reads service env vars' : ''}`);
    if (envReferences.length)
      lines.push(`  Service env vars sent: ${JSON.stringify(envReferences)}`);
  }
  return `${lines.join('\n')}\n`;
}
