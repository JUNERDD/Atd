import type {
  MemoryCreateRequest,
  MemoryProblem,
  MemoryProposal,
  MemorySaveRequest,
  MemorySettingsRequest,
  MemoryUnit,
} from '@atd/agent-contracts';

/**
 * Memory as Settings, Personal's Memory tab and the `@` panel show it: every unit in Settings order
 * (a turned-off one stays listed, editable and deletable, but runs cannot read, search, learn from
 * or reference it), the learner's pending proposals, unit files the service could not read, and
 * the learning settings. `error` says why the last read failed, or that the service is not
 * connected; it is empty after a read that answered.
 */
export interface MemorySnapshot {
  units: MemoryUnit[];
  proposals: MemoryProposal[];
  problems: MemoryProblem[];
  paused: boolean;
  askFirst: boolean;
  error: string;
}

/** What a unit write answers: the unit as saved, and the snapshot that lists it. */
export interface MemoryUnitWrite {
  unit: MemoryUnit;
  snapshot: MemorySnapshot;
}

/** What accepting a proposal answers: the Personal skill a skill proposal created, if any. */
export interface MemoryProposalAccepted {
  skill: string | null;
  snapshot: MemorySnapshot;
}

/** Memory read and mutation methods shared by `AgentBridge` (one-way sub-contract). */
export interface MemoryBridge {
  /** Reads memory; a failed read, or no connection, is reported in the snapshot's `error`. */
  memory: () => Promise<MemorySnapshot>;
  /**
   * Pauses or resumes learning, or turns Ask before saving on or off. Each memory write below
   * resolves after the snapshot it produced has been published as a `memory` event.
   */
  saveMemorySettings: (settings: MemorySettingsRequest) => Promise<MemorySnapshot>;
  /** Creates a unit written in Settings; a missing name is derived from the description. */
  createMemoryUnit: (input: MemoryCreateRequest) => Promise<MemoryUnitWrite>;
  /**
   * Saves the given fields of one unit. Rejects with the service's message when `revision` is
   * stale (the unit changed since it was read) or a field is refused, such as a taken name.
   */
  saveMemoryUnit: (input: MemorySaveRequest) => Promise<MemoryUnitWrite>;
  /** Moves one unit to the memory trash. */
  deleteMemoryUnit: (id: string) => Promise<MemorySnapshot>;
  /** Turns one unit on or off for runs. */
  toggleMemoryUnit: (id: string, enabled: boolean) => Promise<MemorySnapshot>;
  /** Clears a learned unit's New badge once it has been opened. */
  markMemoryUnitReviewed: (id: string) => Promise<MemorySnapshot>;
  /** Applies one proposal; a skill proposal creates that Personal skill and names it. */
  acceptMemoryProposal: (id: string) => Promise<MemoryProposalAccepted>;
  /** Drops one proposal without applying it. */
  dismissMemoryProposal: (id: string) => Promise<MemorySnapshot>;
}
