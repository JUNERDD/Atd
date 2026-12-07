import { randomUUID } from 'node:crypto';
import {
  errorMessage,
  type Automation,
  type AutomationRun,
  type FolderRef,
} from '@atd/agent-contracts';
import { decideFire, fireFingerprint, type FrozenComputer } from './computer-fire.js';
import type { EngineDeps } from './engine-deps.js';
import { absoluteFiles, type FolderWatch } from './folder-watch.js';
import { fireFacts, type FireFacts, type Upstream } from './prompt.js';
import { recordFire, type FireRequest } from './records.js';

/** What a fire carries besides its request. */
export interface FireExtras {
  folder?: FolderRef;
  upstream?: Upstream;
  /** Chained fires before this one (0: no other automation fired it). */
  depth: number;
}

export interface Queued {
  automationId: string;
  record: AutomationRun;
  taskId: string;
  facts: FireFacts;
  filePaths: string[];
  depth: number;
  /** What a computer automation's receipt froze. */
  frozen?: FrozenComputer;
}

/** Records a fire before preparing the queued work it authorizes. */
export async function prepareFire(
  deps: EngineDeps,
  folderWatch: FolderWatch,
  automation: Automation,
  request: FireRequest,
  now: number,
  extras: FireExtras,
): Promise<{ record: AutomationRun | null; queued?: Queued }> {
  const recordId = randomUUID();
  const fingerprint = await fireFingerprint(automation, deps.paths.root);
  const unresolved = extras.upstream?.unresolved ?? false;
  const receipt = await deps.store.change((draft) => {
    const live = draft.definitions.automations.find((item) => item.id === automation.id);
    if (!live) return null;
    const state = draft.state.automations[live.id];
    const decision = decideFire(live, state, deps.computer, fingerprint, unresolved);
    const blocked = 'blocked' in decision ? decision.blocked : undefined;
    const fired = recordFire(draft, live, request, now, recordId, blocked);
    return fired && { ...fired, frozen: 'frozen' in decision ? decision.frozen : undefined };
  });
  if (!receipt?.fired) return { record: receipt?.record ?? null };
  // Only once the receipt is durable do the files count as handled (decision D8). A snapshot
  // that cannot be written may fire the files again later; the run itself still starts.
  if (request.files?.length)
    await folderWatch.consume(automation.id, request.files).catch((error: unknown) =>
      deps.log.warn('Fired files could not be marked in the folder snapshot.', {
        automationId: automation.id,
        error: errorMessage(error),
      }),
    );
  const queued: Queued = {
    automationId: automation.id,
    record: receipt.record,
    taskId: randomUUID(),
    facts: fireFacts(request, now, extras.folder?.name, extras.upstream),
    filePaths: extras.folder ? absoluteFiles(extras.folder, request.files ?? []) : [],
    depth: extras.depth,
    ...(receipt.frozen ? { frozen: receipt.frozen } : {}),
  };
  return { record: receipt.record, queued };
}
