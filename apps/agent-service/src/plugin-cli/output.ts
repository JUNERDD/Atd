import type { PluginDevReport, PluginDevReview } from '@atd/agent-contracts';

/**
 * What `atd plugin` prints and how it exits. Every command prints text for people, or with
 * `--json` one JSON value per line (a stream of them for `logs --follow` and `dev`), so an agent
 * can parse it; failures print `{"error": "…"}`. The exit codes are the contract harnesses read.
 */

export const EXIT = {
  ok: 0,
  /** A check, build or reinstall failed. */
  failed: 1,
  usage: 2,
  /** The service is unavailable, or Atd must be restarted (or opened) first. */
  unavailable: 3,
  /** Waiting on the user: a review, an install or the plugin's switch. */
  waiting: 4,
} as const;
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

/** A failure with the exit code it ends the command with. */
export class CliError extends Error {
  constructor(
    message: string,
    readonly exitCode: ExitCode,
  ) {
    super(message);
  }
}

export class Output {
  constructor(readonly json: boolean) {}

  /** Prints `value` with `--json`, the text lines otherwise. */
  print(value: unknown, text: () => readonly string[]): void {
    if (this.json) process.stdout.write(`${JSON.stringify(value)}\n`);
    else for (const line of text()) process.stdout.write(`${line}\n`);
  }

  /** Progress for people (stderr), never part of the `--json` output. */
  info(line: string): void {
    if (!this.json) process.stderr.write(`${line}\n`);
  }

  error(message: string): void {
    if (this.json) process.stdout.write(`${JSON.stringify({ error: message })}\n`);
    else process.stderr.write(`atd: ${message}\n`);
  }
}

function list(label: string, values: readonly string[]): string[] {
  return values.length ? [`${label}:`, ...values.map((value) => `  - ${value}`)] : [];
}

/** The review summary: what installing the bundle asks the user to accept. */
export function reviewLines(review: PluginDevReview): string[] {
  const none = (values: readonly string[]) => (values.length ? values.join(', ') : 'none');
  const runtime = review.runtime;
  return [
    'Installing it asks the user to review:',
    `  kinds: ${none(review.kinds)}`,
    `  runtime: ${
      runtime
        ? `${runtime.entry} (activation: ${none(runtime.activation)}; resident: ${runtime.resident ? 'yes' : 'no'})`
        : 'none'
    }`,
    `  capabilities: ${none(review.capabilities.map((item) => `${item.op} (${item.purpose})`))}`,
    `  internet hosts: ${review.anyHost ? 'ANY HOST (*)' : none(review.netHosts)}`,
    `  hooks: ${none(review.hooks.map((hook) => `${hook.event} (${hook.mode})`))}`,
    `  executables: ${none(review.executables)}`,
  ];
}

/** A check or build report as text. */
export function reportLines(command: 'check' | 'build', report: PluginDevReport): string[] {
  const where = report.ran === 'service' ? 'in Atd' : 'locally';
  const name = report.pluginId
    ? `${report.pluginId}${report.version ? ` ${report.version}` : ''}`
    : report.project;
  const typecheck = report.typecheck;
  return [
    report.ok
      ? `${command} passed: ${name} (ran ${where})`
      : `${command} failed: ${name} (ran ${where})`,
    ...list('Errors', report.errors),
    ...(report.log ? ['Builder output (end):', report.log] : []),
    ...(typecheck
      ? typecheck.failure
        ? [`Type check did not finish: ${typecheck.failure}`]
        : typecheck.ok
          ? ['Type check: no errors.']
          : [
              `Type check: ${typecheck.errorCount} error(s), paths relative to plugin/ (they never block a build):`,
              ...typecheck.errors.map((line) => `  ${line}`),
            ]
      : []),
    ...list('Manifest diagnostics', report.diagnostics),
    ...list('Notes', report.notes),
    ...(report.review ? reviewLines(report.review) : []),
    ...(report.output ? [`Built: ${report.output}`] : []),
  ];
}
