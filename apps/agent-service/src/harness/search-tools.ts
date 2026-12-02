import path from 'node:path';
import type { TSchema } from 'typebox';
import type { ExtensionFactory, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { entitledEntry } from '../extraction-access.js';
import { parentSourceCheck } from '../file-tool-gate.js';
import { inGrantedFolder } from '../folders/access.js';
import type { RunMaterial, SessionFactoryDeps } from '../pi-session.js';
import { ResourceStore, type TaskResources } from '../resources.js';
import {
  realAncestorPath,
  resolveToolPath,
  resourceIdAt,
  userAgentsReadRoots,
  withinRoots,
} from '../service-fs.js';
import { loadedSkillDirs } from '../skills/load-skill-tool.js';
import { hasForcedAsk } from './forced-ask.js';
import type { RunnerContext } from '../task-runner.js';
import type { HarnessDeps } from './deps.js';
import { resolveRoots } from './search/confine.js';
import {
  pathArgument,
  precheckSearch,
  searchCall,
  searchDefinitions,
  type SearchRun,
} from './search/tools.js';

/** What the search tools use of the harness deps: the task, its current run and the gate. */
export type SearchToolsDeps = Pick<HarnessDeps, 'cwd' | 'gate' | 'sessions'> & {
  runner: Pick<
    SessionFactoryDeps,
    'taskId' | 'currentRunId' | 'executionId' | 'currentMaterial' | 'audit'
  > & {
    ctx: Pick<RunnerContext, 'ledger' | 'paths'>;
  };
};

/** The run's read-only material a call reaches without a confirmation, as `read` reaches it. */
interface OwnMaterial {
  kind: 'skill' | 'resource' | 'folder' | 'extraction';
  /**
   * The one place in the data dir the call may reach, as a root of its own: a resource's file or an
   * extraction entry's directory, never the store that holds it.
   */
  root?: string;
}

/** The run's granted folders and skill directories, as the current run sees them. */
interface RunRoots {
  folders: readonly string[];
  skills: readonly string[];
}

/**
 * grep / find / ls: pi's built-in tools with confined pluggable operations. The names are
 * snapshot tools, so these registrations must exist whenever the binding allows them: they
 * shadow pi's own unconfined built-ins. Every call is confined to the task folder, `~/.agents`
 * with its linked skills (userAgentsReadRoots), the folders granted to the task as the current
 * run started, the directories of the run's skills, a resource of the task (an attachment or
 * kept output), or the extraction entry of a document that is one of those or in the task folder
 * (extraction-access.ts); a path elsewhere, another task's resources and entries among them,
 * throws before the gate. A task-folder call passes the gate as `read:inside`, which no tier
 * prompts for but every call is audited under; a `~/.agents` call as `read:outside`, like a read
 * there. The run's own material (skills, the task's resources, granted folders, those entries)
 * skips the gate exactly as the read tool does (file-tool-gate.ts `ownMaterial`) and is audited as
 * `<tool>:<kind>`. Children keep the task folder and the entries of what they may read
 * (search/tools.ts).
 */
export function searchToolsExtension(deps: SearchToolsDeps): ExtensionFactory {
  const resources = new ResourceStore(deps.runner.ctx.ledger, deps.runner.ctx.paths).forTask(
    deps.runner.taskId,
  );
  const tools = searchDefinitions(deps.cwd);
  return (pi) => {
    pi.registerTool(gated(tools.grep, deps, resources, (call, args) => call.grep(args)));
    pi.registerTool(gated(tools.find, deps, resources, (call, args, id) => call.find(id, args)));
    pi.registerTool(gated(tools.ls, deps, resources, (call, args, id) => call.ls(id, args)));
  };
}

function gated<T extends TSchema, D>(
  tool: ToolDefinition<T, D>,
  deps: SearchToolsDeps,
  resources: TaskResources,
  run: SearchRun<Parameters<ToolDefinition<T, D>['execute']>[1], D>,
): ToolDefinition<T, D> {
  return {
    ...tool,
    async execute(id, args, signal) {
      signal?.throwIfAborted();
      const material = deps.runner.currentMaterial();
      const folders = material.folders.map((folder) => folder.path);
      const skills = runSkillDirs(material, deps.sessions);
      const target = pathArgument(args) || '.';
      // Searches recurse, so a path that holds the data dir keeps the gate (folders/access.ts).
      const own = await ownMaterial(deps, resources, target, { folders, skills }, tool.name);
      // The call's roots, resolved once: every path its operations touch is checked against them.
      const roots = await resolveRoots(deps.cwd, [
        ...(await userAgentsReadRoots()),
        ...folders,
        ...skills,
        ...(own?.root ? [own.root] : []),
      ]);
      const location = await precheckSearch(roots, deps.cwd, tool.name, args);
      const base = {
        taskId: deps.runner.taskId,
        runId: deps.runner.currentRunId(),
        toolCallId: id,
      };
      // A search a plugin marked for a confirm goes to the gate even inside its own material.
      const marked = hasForcedAsk({ ...base, executionId: deps.runner.executionId() });
      if (own && !marked)
        deps.runner.audit({ ...base, tool: `${tool.name}:${own.kind}`, decision: own.kind });
      else
        await deps.gate({
          toolCallId: id,
          scope: { tool: 'read', location },
          title: `${tool.name}: ${(pathArgument(args) ?? '.').slice(0, 300)}`,
          detail: JSON.stringify({ tool: tool.name, args }),
          signal: signal ?? undefined,
        });
      // pi's context is not needed: these tools resolve paths against `deps.cwd`, its cwd.
      return run(searchCall(deps.cwd, roots, signal), args, id);
    },
  };
}

/**
 * The directories of the current run's skills: those selected for it and catalog skills its
 * context carries (a `load_skill` result), as pi-session.ts gives them to the read tool.
 */
function runSkillDirs(material: RunMaterial, sessions: SearchToolsDeps['sessions']): string[] {
  return [
    ...material.skills.map((skill) => skill.baseDir),
    ...loadedSkillDirs(material.catalog, sessions.buildContextEntries()),
  ];
}

/**
 * Which of the run's own material `target` is in, checked in the read tool's order: the run's
 * skills, the task's resources, the granted folders, then an extraction entry of a source the
 * parent reads without a confirmation (file-tool-gate.ts `parentSourceCheck`).
 */
async function ownMaterial(
  deps: SearchToolsDeps,
  resources: TaskResources,
  target: string,
  run: RunRoots,
  tool: string,
): Promise<OwnMaterial | null> {
  if (await withinRoots(run.skills, deps.cwd, target)) return { kind: 'skill' };
  const id = await resourceIdAt(resources.dir, deps.cwd, target);
  if (id !== null && resources.owns(id))
    return { kind: 'resource', root: path.join(resources.dir, id) };
  const dataDir = deps.runner.ctx.paths.root;
  if (await inGrantedFolder(run.folders, dataDir, deps.cwd, target, tool !== 'ls'))
    return { kind: 'folder' };
  const mayOpen = parentSourceCheck({
    cwd: deps.cwd,
    dataDir,
    skillDirs: () => run.skills,
    taskResources: resources,
    folders: () => run.folders,
  });
  const real = await realAncestorPath(resolveToolPath(deps.cwd, target));
  const entry = await entitledEntry(dataDir, real, mayOpen);
  return entry ? { kind: 'extraction', root: entry } : null;
}
