import type { GrantScope } from '@atd/agent-contracts';

/**
 * Tracks click-approval and editable-draft review constraints for one live voice-call run.
 * A reviewed draft proposal is plain text data and never authorizes a subsequent tool or MCP write.
 */
export class CallReview {
  declined = false;
  private state: 'none' | 'editing' | 'reviewed' | 'cancelled' = 'none';

  constructor(
    private readonly root: boolean,
    private readonly continuation: boolean,
  ) {}

  edit() {
    if (!this.root || this.state === 'editing' || this.state === 'cancelled' || this.declined)
      throw new Error('There is no active call request for this draft.');
    this.state = 'editing';
    return (selected: boolean) => {
      this.state = selected ? 'reviewed' : 'cancelled';
    };
  }

  requiresClick(scope: GrantScope): boolean {
    if (
      scope.tool === 'read' ||
      scope.tool === 'web' ||
      (scope.tool === 'computer' && scope.effect === 'read')
    )
      return false;
    if (this.declined) throw new Error('The action was declined. Stop and report what remains.');
    if (this.state === 'cancelled' || this.state === 'editing')
      throw new Error('This draft was not selected. Do not change the target.');
    // Returning untrusted output to the agent never carries a grant to act on it.
    return this.continuation || this.state === 'reviewed';
  }

  get canHandOff(): boolean {
    return !this.declined && this.state === 'none';
  }
}

/** Service-scoped registry of active voice-call review states, cleaned up per run, task, and shutdown. */
export class CallReviewStore {
  private readonly entries = new Map<string, { taskId: string; review: CallReview }>();

  begin(taskId: string, runId: string, root: boolean, continuation: boolean): CallReview {
    const review = new CallReview(root, continuation);
    this.entries.set(runId, { taskId, review });
    return review;
  }

  get(runId: string): CallReview | undefined {
    return this.entries.get(runId)?.review;
  }

  end(runId: string): void {
    this.entries.delete(runId);
  }

  clearTask(taskId: string): void {
    for (const [runId, entry] of this.entries)
      if (entry.taskId === taskId) this.entries.delete(runId);
  }

  clear(): void {
    this.entries.clear();
  }
}
