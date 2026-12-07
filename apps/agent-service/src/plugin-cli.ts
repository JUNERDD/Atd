#!/usr/bin/env node
/**
 * `atd`: the command line Atd ships (`Atd.app/Contents/Resources/bin/atd`) so agents and people
 * outside Atd build plugins with the checks the in-app agent uses. Offline commands (`init`,
 * `types`, and `check`/`build` while Atd is closed) run here; the others call the running Atd's
 * developer routes with the plugin development token. Nothing it does installs, enables, accepts a
 * review, grants or trusts: those stay with the user in Atd.
 */
import '@atd/app-kit/windows-broker';
import { parseArgs } from 'node:util';
import { ATD_HOST_API_VERSION, errorMessage } from '@atd/agent-contracts';
import { runProjectCommand } from './plugin-cli/build.js';
import { cliBuild } from './plugin-cli/context.js';
import { runDev } from './plugin-cli/dev.js';
import { initLines, initProject } from './plugin-cli/init.js';
import { runLogs, runQuery, runReload, runStatus } from './plugin-cli/inspect.js';
import { CliError, EXIT, Output, type ExitCode } from './plugin-cli/output.js';
import { findProject } from './plugin-cli/project.js';
import { runPush } from './plugin-cli/push.js';
import { exportSkill } from './plugin-cli/skill.js';
import { writeSnapshot } from './plugin-cli/types.js';

const USAGE = `Usage: atd plugin <command> [options]

  init [dir]                    Lay out a plugin project (plugin/, tsconfig.json, .atd/sdk)
  types [dir]                   Refresh the SDK type snapshot in .atd/sdk
  check [dir]                   Stage, build and type-check the plugin without keeping the bundle
  build [dir]                   Build the bundle into .atd/build
  push [dir] [--wait <s>]       Build in Atd, then open its install review or reinstall it
  dev [dir]                     Push on every change under plugin/ and print the runtime log
  status [id|dir]               Install state, revision, review, runtime and diagnostics
  logs [id|dir] [--follow]      The plugin's runtime log
  reload [id|dir]               Restart the plugin's runtime
  slots [--slot <slot>]         The slots this Atd offers plugins
  capabilities [--module <id>]  The capability modules and ops this Atd offers plugins
  skill export <skills-dir>     Write the atd-plugin skill for an agent outside Atd

Options:
  --json      Print one JSON value per line instead of text
  --version   Print the build and host API this CLI belongs to

Exit codes: 0 done; 1 check, build or reinstall failed; 2 usage; 3 Atd is not running or must be
restarted; 4 waiting for the user in Atd (a review, an install or turning the plugin on).`;

type Flag = 'wait' | 'follow' | 'slot' | 'module';

/** Each command's flags (besides `--json`) and how many positionals it takes. */
const COMMANDS: Record<string, { flags: Flag[]; positionals: [min: number, max: number] }> = {
  init: { flags: [], positionals: [0, 1] },
  types: { flags: [], positionals: [0, 1] },
  check: { flags: [], positionals: [0, 1] },
  build: { flags: [], positionals: [0, 1] },
  push: { flags: ['wait'], positionals: [0, 1] },
  dev: { flags: [], positionals: [0, 1] },
  status: { flags: [], positionals: [0, 1] },
  logs: { flags: ['follow'], positionals: [0, 1] },
  reload: { flags: [], positionals: [0, 1] },
  slots: { flags: ['slot'], positionals: [0, 0] },
  capabilities: { flags: ['module'], positionals: [0, 0] },
  skill: { flags: [], positionals: [2, 2] },
};

function parse(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        json: { type: 'boolean' },
        wait: { type: 'string' },
        follow: { type: 'boolean' },
        slot: { type: 'string' },
        module: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean' },
      },
    });
  } catch (error) {
    throw new CliError(`${errorMessage(error)}\n\n${USAGE}`, EXIT.usage);
  }
}

async function version(out: Output): Promise<ExitCode> {
  const { buildId } = await cliBuild();
  const value = { build: buildId ?? 'development', hostApi: ATD_HOST_API_VERSION };
  out.print(value, () => [`atd (build ${value.build}, host API ${value.hostApi})`]);
  return EXIT.ok;
}

async function main(argv: string[], out: Output): Promise<ExitCode> {
  const { values, positionals } = parse(argv);
  if (values.version) return version(out);
  const [group, command, ...rest] = positionals;
  if (values.help || group === undefined) {
    process.stdout.write(`${USAGE}\n`);
    return values.help ? EXIT.ok : EXIT.usage;
  }
  const spec = command === undefined ? undefined : COMMANDS[command];
  if (group !== 'plugin' || command === undefined || !spec)
    throw new CliError(`Unknown command.\n\n${USAGE}`, EXIT.usage);
  const used = (['wait', 'follow', 'slot', 'module'] as const).filter(
    (flag) => values[flag] !== undefined,
  );
  const stray = used.find((flag) => !spec.flags.includes(flag));
  if (stray) throw new CliError(`atd plugin ${command} takes no --${stray}.`, EXIT.usage);
  const [min, max] = spec.positionals;
  if (rest.length < min || rest.length > max)
    throw new CliError(
      `Wrong number of arguments for atd plugin ${command}.\n\n${USAGE}`,
      EXIT.usage,
    );
  const target = rest[0];

  switch (command) {
    case 'init': {
      const result = await initProject(target, out);
      out.print(result, () => initLines(result));
      return EXIT.ok;
    }
    case 'types': {
      const snapshot = await writeSnapshot(await findProject(target));
      out.print(snapshot, () => [
        `Wrote ${snapshot.dir} (${(snapshot.bytes / 1e6).toFixed(1)} MB).`,
      ]);
      return EXIT.ok;
    }
    case 'check':
    case 'build':
      return runProjectCommand(command, target, out);
    case 'push':
      return runPush(target, values.wait === undefined ? undefined : Number(values.wait), out);
    case 'dev':
      return runDev(target, out);
    case 'status':
      return runStatus(target, out);
    case 'logs':
      return runLogs(target, values.follow ?? false, out);
    case 'reload':
      return runReload(target, out);
    case 'slots':
      return runQuery('slots', values.slot, out);
    case 'skill':
      if (target !== 'export')
        throw new CliError('Usage: atd plugin skill export <skills-dir>', EXIT.usage);
      return exportSkill(rest[1], out);
    default:
      return runQuery('capabilities', values.module, out);
  }
}

const out = new Output(process.argv.includes('--json'));
main(process.argv.slice(2), out).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    out.error(errorMessage(error));
    process.exitCode = error instanceof CliError ? error.exitCode : EXIT.failed;
  },
);
