import { randomUUID } from 'node:crypto';
import {
  errorMessage,
  type Automation,
  type AutomationOutcome,
  type AutomationRun,
  type FolderRef,
  type TelemetryBucket,
} from '@atd/agent-contracts';
import type { TelemetryObservation } from '../telemetry/index.js';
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
  /** Stays with the live queue and supervision only. Recovered runs never acquire a grant. */
  observation: TelemetryObservation | undefined;
}

/** Freeze the grant and write the receipt before consuming the folder snapshot or queuing. */
export async function issueReceipt(
  deps: EngineDeps,
  folderWatch: FolderWatch,
  automation: Automation,
  request: FireRequest,
  now: number,
  extras: FireExtras,
): Promise<{ record: AutomationRun; queued?: Queued } | null> {
  const observation = deps.telemetry?.capture();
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
  if (!receipt) return null;
  const { record } = receipt;
  if (!receipt.fired) {
    // A repeated rate-limit or pause can return an older skip. Count a new record only once.
    if (record.id === recordId) observation?.observe('automation_result', 'skipped');
    return { record };
  }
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
    record,
    taskId: randomUUID(),
    facts: fireFacts(request, now, extras.folder?.name, extras.upstream),
    filePaths: extras.folder ? absoluteFiles(extras.folder, request.files ?? []) : [],
    depth: extras.depth,
    ...(receipt.frozen ? { frozen: receipt.frozen } : {}),
    observation,
  };
  return { record, queued };
}

/** The same successful result covers both notification policies, regardless of answer contents. */
const results = {
  delivered: 'completed',
  nothingNew: 'completed',
  needsAttention: 'needs_attention',
  failed: 'failed',
  timedOut: 'timeout',
  stopped: 'cancelled',
  interrupted: 'cancelled',
  skipped: 'skipped',
} as const satisfies Record<
  Exclude<AutomationOutcome, 'running'>,
  TelemetryBucket<'automation_result'>
>;

export function observeSettlement(
  observation: TelemetryObservation | undefined,
  outcome: AutomationOutcome,
) {
  if (outcome !== 'running') observation?.observe('automation_result', results[outcome]);
}
