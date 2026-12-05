import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { Type, type Static } from 'typebox';
import type { ExtensionFactory } from '@earendil-works/pi-coding-agent';
import { AppApiNameSchema, AppIdSchema, parse } from '@atd/agent-contracts';
import { recordCreated, type ViewSession } from '../file-view/ledger.js';
import type { HarnessDeps } from '../harness/deps.js';
import type { Gate } from '../harness/gate.js';
import { buildReview } from './build-review.js';
import { dependencyChange } from './dependencies.js';
import { AppFailure } from './errors.js';
import { buildFromTask } from './lifecycle.js';
import { scaffoldApp } from './scaffold.js';
import { auditUnattended, isUnattendedRun, UNATTENDED_DECLINED } from '../unattended.js';
import { AppService } from './service.js';
import { APP_TOOL } from './tool-name.js';

export { APP_TOOL } from './tool-name.js';

/** Diagnostics lines one `diagnostics` call returns, newest last. */
const DIAGNOSTICS_LINES = 60;
/** Characters of a `call` result the model reads. */
const RESULT_CHARS = 20_000;

const Dir = Type.String({
  minLength: 1,
  maxLength: 200,
  description: 'The app source folder, relative to the task folder. Default "app".',
});

/** The validated call: one variant per operation. */
const AppCallSchema = Type.Union([
  Type.Object(
    { op: Type.Literal('scaffold'), dir: Type.Optional(Dir) },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      op: Type.Literal('build'),
      dir: Type.Optional(Dir),
      summary: Type.String({ minLength: 1, maxLength: 500 }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    { op: Type.Literal('diagnostics'), appId: AppIdSchema },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      op: Type.Literal('call'),
      appId: AppIdSchema,
      name: AppApiNameSchema,
      input: Type.Optional(Type.Unknown()),
    },
    { additionalProperties: false },
  ),
  Type.Object({ op: Type.Literal('list') }, { additionalProperties: false }),
]);
type AppCall = Static<typeof AppCallSchema>;

/** What the model sees; providers need an object root, so the union above is flattened here. */
export const AppToolParametersSchema = Type.Object(
  {
    op: Type.Union(
      [
        Type.Literal('scaffold'),
        Type.Literal('build'),
        Type.Literal('diagnostics'),
        Type.Literal('call'),
        Type.Literal('list'),
      ],
      {
        description:
          "scaffold: copy the starter app into dir when it is missing or empty. build: type-check, build and publish dir; the first build of this run publishes the next version (the first build ever creates the app) and later builds of the run update that version in place. diagnostics: recent build, type, frontend, backend and widget errors of an app. call: run one backend api function of this task's app. list: the user's apps.",
      },
    ),
    dir: Type.Optional(Dir),
    summary: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 500,
        description:
          'build: one line saying what this version changes; each build of the run replaces it, so cover the whole request, not only the last fix.',
      }),
    ),
    appId: Type.Optional(
      Type.String({ description: 'diagnostics, call: the app id that build or list reported.' }),
    ),
    name: Type.Optional(Type.String({ description: 'call: the api function name.' })),
    input: Type.Optional(
      Type.Unknown({ description: 'call: the JSON input of the api function; omit for none.' }),
    ),
  },
  { additionalProperties: false },
);

const DESCRIPTION =
  "Create and maintain the user's Atd apps from the source in this task folder. Ops: scaffold { dir? } starts a new app from the working Notes starter (never overwrites); build { dir?, summary } type-checks, builds and publishes the source, creating the app on its first build, and starts its backend once: the first build of this run publishes a new version and later builds of the run update that version in place (the result says updated), so build as often as useful; build also installs the npm packages atd-app.json declares in dependencies; a failed build publishes nothing and lists every error; diagnostics { appId } reads recent errors (build, type check, page, backend, widgets); call { appId, name, input? } runs one backend api function of this task's app, through the same consent-gated capabilities the app uses; list shows the user's apps. dir defaults to \"app\".";

interface ToolContext {
  dataDir: string;
  cwd: string;
  taskId: string;
  runId: () => string;
  gate: Gate;
  /** Whether the current run is unattended (unattended.ts): nobody answers a consent then. */
  unattended: () => boolean;
  audit: (entry: Record<string, unknown>) => void;
}

/** The folder `dir` names, which must stay inside the task folder. */
function taskFolder(cwd: string, dir = 'app'): string {
  const target = path.resolve(cwd, dir);
  if (path.isAbsolute(dir) || !target.startsWith(cwd + path.sep))
    throw new Error(`"${dir}" must be a folder inside the task folder.`);
  return target;
}

/**
 * Runs one call; answers the model text and, for a build, the card's details. `session` is the
 * session the call runs in, which a scaffold records as the creator of the starter files.
 */
export async function runAppCall(
  ctx: ToolContext,
  args: unknown,
  toolCallId: string,
  signal: AbortSignal | undefined,
  session?: ViewSession,
): Promise<{ text: string; details: unknown }> {
  const call: AppCall = parse(AppCallSchema, args);
  const service = await AppService.for(ctx.dataDir);
  const gate = (title: string, detail: string) =>
    ctx.gate({ toolCallId, scope: { tool: 'app' }, title, detail, signal });
  switch (call.op) {
    case 'list': {
      const apps = service.directory.entries().map(({ kind, app }) => ({
        appId: app.id,
        name: app.name,
        description: app.description,
        version: app.currentVersion,
        thisTask: app.sourceTaskId === ctx.taskId,
        // False while the app still runs on its old backend, where only the global fetch works.
        migrated: kind === 'plugin',
      }));
      return {
        text: apps.length ? JSON.stringify(apps) : 'The user has no apps yet.',
        details: {},
      };
    }
    case 'diagnostics': {
      service.directory.get(call.appId);
      const lines = (await service.diagnostics.read(call.appId)).slice(-DIAGNOSTICS_LINES);
      const text = lines
        .map(
          (line) =>
            `${line.at} ${line.source} ${line.level} v${line.version ?? '-'}: ${line.message}${line.detail ? `\n${line.detail.slice(0, 2000)}` : ''}`,
        )
        .join('\n');
      return { text: text || 'No diagnostics.', details: {} };
    }
    case 'scaffold': {
      const target = taskFolder(ctx.cwd, call.dir);
      await gate('Start an app from the starter', path.relative(ctx.cwd, target));
      const scaffold = await scaffoldApp(target);
      // The session made the starter files, so replacing one with `write` needs no read first
      // (file-view/stale.ts): create-app replaces them with the user's app right away.
      if (session) {
        const created = scaffold.files.map((file) => realpath(path.join(target, file)));
        const reals = (await Promise.allSettled(created)).flatMap((settled) =>
          settled.status === 'fulfilled' ? [settled.value] : [],
        );
        await recordCreated(session, reals, toolCallId);
      }
      return { text: JSON.stringify(scaffold), details: {} };
    }
    case 'build': {
      const folder = taskFolder(ctx.cwd, call.dir);
      const dir = path.relative(ctx.cwd, folder);
      // New third-party code shows in the prompt before it is installed, and so does what the
      // build may use: approving it reviews the app's plugin (build-review.ts).
      const existing = service.directory.bySourceTask(ctx.taskId);
      const previous = existing ? await service.directory.buildDir(existing) : null;
      const manifestFile = path.join(folder, 'atd-app.json');
      const change = await dependencyChange(previous, manifestFile);
      const packages = change ? `; npm packages: ${change}` : '';
      const review = await buildReview(manifestFile, existing?.kind === 'legacy');
      const detail = `${dir}: ${call.summary}${packages}${review ? `\n${review}` : ''}`;
      await gate('Build and publish the app', detail);
      const outcome = await buildFromTask(service, {
        taskId: ctx.taskId,
        runId: ctx.runId(),
        dir,
        summary: call.summary,
      });
      return { text: JSON.stringify(outcome.report), details: outcome.details };
    }
    case 'call': {
      const app = await service.detail(call.appId);
      if (app.sourceTaskId !== ctx.taskId)
        throw new AppFailure(403, 'forbidden', 'call runs only the app this task builds.');
      // A capability nobody answered yet waits for the person's consent (its module consent);
      // with nobody present that wait would only time out, so the call is refused at once.
      const unanswered = app.capabilities.filter((cap) => app.grants[cap] === undefined);
      if (unanswered.length && ctx.unattended()) {
        const title = `${app.name} needs consent for ${unanswered.join(', ')}`;
        auditUnattended(ctx.audit, {
          taskId: ctx.taskId,
          runId: ctx.runId(),
          tool: APP_TOOL,
          kind: 'confirm',
          title,
        });
        throw new AppFailure(403, 'forbidden', `${UNATTENDED_DECLINED} (${title})`);
      }
      const input = call.input ?? null;
      await gate(`Call ${call.name} of ${app.name}`, JSON.stringify(input).slice(0, 4000));
      const value = await service.backends.call(
        call.appId,
        call.name,
        input,
        signal ? { signal } : {},
      );
      return { text: JSON.stringify(value ?? null).slice(0, RESULT_CHARS), details: {} };
    }
  }
}

/** The parent session's `app` tool; its side effects pass the `{ tool: 'app' }` gate. */
export function appExtension(deps: HarnessDeps): ExtensionFactory {
  const { runner } = deps;
  const ctx: ToolContext = {
    dataDir: runner.ctx.paths.root,
    cwd: deps.cwd,
    taskId: runner.taskId,
    runId: runner.currentRunId,
    gate: deps.gate,
    unattended: () => isUnattendedRun(runner.ctx.ledger, runner.taskId, runner.currentRunId()),
    audit: runner.audit,
  };
  return (pi) => {
    pi.registerTool({
      name: APP_TOOL,
      label: 'Apps',
      description: DESCRIPTION,
      parameters: AppToolParametersSchema,
      executionMode: 'sequential',
      async execute(toolCallId, params, signal, _onUpdate, pi) {
        signal?.throwIfAborted();
        // The parent session, as its file tools know it (file-view/tools.ts `FileViews`).
        const session: ViewSession = {
          taskId: runner.taskId,
          id: pi.sessionManager.getSessionId(),
          role: 'parent',
        };
        const { text, details } = await runAppCall(
          ctx,
          params,
          toolCallId,
          signal ?? undefined,
          session,
        );
        return { content: [{ type: 'text', text }], details };
      },
    });
  };
}
