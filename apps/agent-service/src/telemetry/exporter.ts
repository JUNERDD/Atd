import {
  isTelemetrySubmission,
  type TelemetryKind,
  type TelemetrySubmission,
  needsAdvancedConsent,
} from '@atd/agent-contracts';

/** Send just one closed histogram per randomized tick. No client ID, date or shared envelope. */
export class TelemetryExporter {
  private active: { row: TelemetrySubmission; controller: AbortController } | undefined;

  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  abort(kind?: TelemetryKind): void {
    if (!this.active) return;
    const { row, controller } = this.active;
    if (!kind || kind === row.kind || (kind === 'advanced' && needsAdvancedConsent(row.metric)))
      controller.abort();
  }

  async send(row: TelemetrySubmission, url: string): Promise<boolean> {
    if (this.active) return false;
    if (!isTelemetrySubmission(row)) return false;
    const controller = new AbortController();
    this.active = { row, controller };
    try {
      const response = await this.fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(row),
        redirect: 'manual',
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
      });
      await response.body?.cancel().catch(() => undefined);
      // An old gateway may reject the new schema. Keep bounded data until it upgrades or expires.
      return response.status === 202 && !controller.signal.aborted;
    } catch {
      return false;
    } finally {
      this.active = undefined;
    }
  }
}
