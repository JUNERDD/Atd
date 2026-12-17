import {
  canonicalJson,
  findModelAlias,
  instructionCapabilities,
  parseInstructionTokens,
  snapshotToolsFor,
  type ServiceCommandFull,
  type TaskRun,
  type TaskInput,
  type ServiceModel,
} from '@atd/agent-contracts';
import { ConnectionStore } from '../credentials/connections.js';
import { loadRunMcpSelection } from '../mcp/staging.js';
import { skillProfilePaths } from '../skills/profile.js';
import { loadRunRole, roleAllowedSkills } from '../skills/roles.js';
import { resolvePreview } from '../tasks/preview.js';
import { resolveRunModel, selectRunDefaults, TEMP_CONNECTION_ID } from '../tasks/run-selection.js';
import type { TurnContext } from './spoken-discover.js';

export function spokenPolicy({ snapshot }: TaskRun, command: ServiceCommandFull) {
  const { connectionId, modelId } = snapshot.model;
  return {
    tools: snapshotToolsFor(command.tools),
    memory: snapshot.memory && command.memory !== 'off',
    ...(command.model.mode === 'inherit' ? { model: { connectionId, modelId } } : {}),
  };
}

/** Freeze the calling run's actual ceiling before it releases its per-run MCP record.
 * A spoken step never consumes or changes selections staged for the person's next message. */
export async function spokenScope(ctx: Pick<TurnContext, 'dataDir' | 'agentDir' | 'root'>) {
  const profile = skillProfilePaths(ctx.dataDir, ctx.agentDir);
  const [owner, mcp, connections] = await Promise.all([
    loadRunRole(profile, ctx.root.id),
    loadRunMcpSelection(ctx.dataDir, ctx.root.id),
    ConnectionStore.load(ctx.dataDir),
  ]);
  if (!owner || !owner.capabilities.tools.includes('command'))
    throw new Error('This task does not permit commands.');
  const { role, capabilities } = owner;
  return (command: ServiceCommandFull) => {
    const { skills, references } = instructionCapabilities(
      command.dispatch ? [] : parseInstructionTokens(command.instructions),
    );
    if (
      !snapshotToolsFor(command.tools).every((tool) => capabilities.tools.includes(tool)) ||
      roleAllowedSkills(role, capabilities.revokedSkills, skills).length !== skills.length
    )
      return;
    // A stale alias or removed connection excludes only its own command from discovery.
    if (
      command.model.mode === 'alias' &&
      !findModelAlias(connections.data.aliases, command.model.aliasId)
    )
      return;
    const { selection } = selectRunDefaults(connections, {
      requested: spokenPolicy(ctx.root, command).model ?? null,
      command: command.model,
    });
    if (
      !selection ||
      (selection.connectionId !== TEMP_CONNECTION_ID &&
        !connections.data.connections.some(
          (c) => c.connectionId === selection.connectionId && c.connected,
        ))
    )
      return;
    const model = resolveRunModel(connections, selection);
    if (
      command.model.mode === 'inherit' &&
      canonicalJson(model) !== canonicalJson(ctx.root.snapshot.model)
    )
      return;
    return {
      model,
      scope: {
        skills,
        references,
        roleId: role.roleId,
        roleRevision: role.revision,
        mcpTools: mcp?.tools ?? null,
      },
    };
  };
}

/** Validate every known prompt before an earlier action can take effect. The launch
 * previews again with the actual prior result and checks the frozen model at acceptance. */
export async function checkSpokenPreview(
  ctx: TurnContext,
  command: ServiceCommandFull,
  input: TaskInput,
  model: ServiceModel,
) {
  const { snapshot } = await resolvePreview(ctx, {
    command,
    input,
    policy: spokenPolicy(ctx.root, command),
  });
  if (
    canonicalJson(snapshot.model) !== canonicalJson(model) ||
    input.files.some(
      (file) => !ctx.ledger.data.resources.some((resource) => resource.id === file.id),
    ) ||
    (!snapshot.instructions.trim() && !input.text.trim() && !input.files.length)
  )
    throw new Error('Review the model and inputs for this command.');
}
