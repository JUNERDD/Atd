// Loads the service-owned task activity board schema from packages/agent-contracts.
import { loadContract } from './contract-schema.mjs';

/** Each contract module and the schemas it contributes, nested ones first. */
const modules = [
  [
    'computer-activity.ts',
    [
      'ComputerActivityTarget',
      'ComputerActivityOperation',
      'ComputerActivityProblem',
      'ComputerActivity',
    ],
  ],
  [
    'task-activity.ts',
    [
      'TaskActivityGrant',
      'TaskActivityRequest',
      'TaskActivityReply',
      'TaskActivityRun',
      'TaskActivitySnapshot',
    ],
  ],
];

export const TASK_ACTIVITY_NAMES = Object.freeze(modules.flatMap(([, list]) => list));

export async function taskActivitySchema() {
  const defs = {};
  for (const [file, list] of modules) {
    const contract = await loadContract(file);
    for (const name of list)
      defs[`${name}Wire`] = JSON.parse(JSON.stringify(contract[`${name}Schema`]));
  }
  return { $defs: defs };
}
