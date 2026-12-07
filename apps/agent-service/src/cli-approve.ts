import { createInterface } from 'node:readline/promises';
import {
  ApprovalPromptResponseSchema,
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
 * `agent-service approve mcp <serverId>` and `approve plugin-trust <pluginId>` ask for an approval;
 * only the user grants it. Each shows what approving would allow (main token, shell-only routes).
 * While Atd's shell is connected, the service has it show its native confirmation and the command
 * waits for the user's answer there: the shell approves, never the terminal. Without a shell (a
 * headless development service), only a `y` typed on an interactive terminal approves
 * (`via: 'cli'`). The service recomputes the fingerprint or content hash, so a server or runtime
 * that changes in between is refused.
 */
export async function approveMcp(dataDir: string, serverId: string): Promise<void> {
  const { url, token } = await service(dataDir);
  const base = `${url}/v1/admin/approvals/mcp`;
  const subject = `${base}/${encodeURIComponent(serverId)}`;
  const details = parse(McpLaunchApprovalDetailsSchema, await call(subject, token));
  process.stdout.write(describe(details));
  if (details.state === 'approved') {
    process.stdout.write('It is already approved as it stands.\n');
    return;
  }
  if (await askedInApp(`${subject}/request`, token)) return;
  if (!(await confirm(`Allow ${JSON.stringify(serverId)} to launch? [y/N] `))) {
    process.stdout.write('Not approved.\n');
    process.exitCode = 1;
    return;
  }
  const body: McpLaunchApproveRequest = {
    serverId,
    fingerprint: details.fingerprint,
    via: 'cli',
  };
  const { approval } = parse(McpLaunchApproveResponseSchema, await call(base, token, { body }));
  process.stdout.write(`Approved ${JSON.stringify(serverId)} at ${approval.approvedAt}.\n`);
}

/** Trusting a plugin's runtime; the terminal path sends back the content hash it showed (409). */
export async function approvePluginTrust(dataDir: string, pluginId: string): Promise<void> {
  const { url, token } = await service(dataDir);
  const base = `${url}/v1/admin/approvals/plugin-trust`;
  const subject = `${base}/${encodeURIComponent(pluginId)}`;
  const details = parse(PluginTrustDetailsSchema, await call(subject, token));
  process.stdout.write(describeTrust(details));
  if (details.state === 'notEligible') throw new Error('This plugin cannot be trusted.');
  if (details.state === 'trusted') {
    process.stdout.write('It is already trusted as it stands.\n');
    return;
  }
  if (await askedInApp(`${subject}/request`, token)) return;
  const question = `Run ${JSON.stringify(pluginId)} without the sandbox? [y/N] `;
  if (!(await confirm(question))) {
    process.stdout.write('Not trusted.\n');
    process.exitCode = 1;
    return;
  }
  const body: PluginTrustRequest = {
    pluginId,
    runtimeContentHash: details.runtimeContentHash,
    via: 'cli',
  };
  const status = parse(PluginRuntimeStatusSchema, await call(base, token, { body }));
  process.stdout.write(
    `Trusted ${JSON.stringify(status.pluginId)}; its runtime now runs trusted.\n`,
  );
}

/**
 * Has Atd ask the user in its own confirmation and reports the answer; false when no shell is
 * connected to show it, so only the terminal can ask.
 */
async function askedInApp(url: string, token: string): Promise<boolean> {
  process.stdout.write('Asking for confirmation in Atd…\n');
  const answer = parse(ApprovalPromptResponseSchema, await call(url, token, {}));
  if (!answer.shown) return false;
  if (answer.result.approved) process.stdout.write('Approved in Atd.\n');
  else {
    process.stdout.write(`Not approved in Atd (${answer.result.reason}).\n`);
    process.exitCode = 1;
  }
  return true;
}

/** The running service's address and main token. */
async function service(dataDir: string): Promise<{ url: string; token: string }> {
  const endpoint = await readEndpoint(dataDir);
  if (!endpoint) throw new Error(`No endpoint metadata in ${dataDir}; is the service running?`);
  const token = await readLocalToken(dataDir, endpoint.serviceId);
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

/** A GET, or a POST when `post` is given (with its JSON body, if any). */
async function call(
  url: string,
  token: string,
  post?: { body?: McpLaunchApproveRequest | PluginTrustRequest },
): Promise<unknown> {
  const body = post?.body;
  const response = await fetch(url, {
    redirect: 'error',
    method: post ? 'POST' : 'GET',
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

/** A `y` typed on an interactive terminal; refuses without one. */
async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY)
    throw new Error(
      'Atd is not connected to confirm this, and approving without it needs an interactive terminal.',
    );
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
