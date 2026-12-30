import type { TelemetryKind, TelemetryRecord } from '@atd/agent-contracts';

const RECENT_SAMPLES_LIMIT = 20;
const SEEN_REPORT_IDS_LIMIT = 256;

function addBounded<T>(set: Set<T>, value: T, limit: number): void {
  set.add(value);
  while (set.size > limit) {
    const oldest = set.values().next().value;
    if (oldest === undefined) break;
    set.delete(oldest);
  }
}

/**
 * Bounded in-memory telemetry preview ring (20 newest-first records) paired with the bounded
 * `crash.ips_summary` `reportId` deduplication set. Both clear immediately on category opt-out.
 */
export class RecentTelemetryRing {
  private readonly samples: TelemetryRecord[] = [];
  private readonly seenReportIds = new Set<string>();

  /** Seeds newest-first preview samples and known crash `reportId`s from loaded spool records. */
  seed(records: readonly TelemetryRecord[]): void {
    for (const record of records.slice(-RECENT_SAMPLES_LIMIT).reverse()) {
      this.samples.push(record);
    }
    for (const record of records) {
      if (record.event === 'crash.ips_summary') {
        addBounded(this.seenReportIds, record.properties.reportId, SEEN_REPORT_IDS_LIMIT);
      }
    }
  }

  /** Prepends `record` so Settings inspection always shows the latest sample first. */
  push(record: TelemetryRecord): void {
    this.samples.unshift(record);
    if (this.samples.length > RECENT_SAMPLES_LIMIT) {
      this.samples.length = RECENT_SAMPLES_LIMIT;
    }
  }

  has(kind: TelemetryKind): boolean {
    return this.samples.some((sample) => sample.kind === kind);
  }

  /** Cloned preview samples filtered to categories currently active for recording. */
  visibleFor(usageActive: boolean, crashActive: boolean): TelemetryRecord[] {
    return structuredClone(
      this.samples.filter((sample) => (sample.kind === 'usage' ? usageActive : crashActive)),
    );
  }

  /** Synchronously reserves a crash `reportId`; returns false if already seen. */
  reserveReportId(reportId: string): boolean {
    if (this.seenReportIds.has(reportId)) return false;
    addBounded(this.seenReportIds, reportId, SEEN_REPORT_IDS_LIMIT);
    return true;
  }

  /** Releases a reservation if persisting the crash record was aborted or failed. */
  releaseReportId(reportId: string): void {
    this.seenReportIds.delete(reportId);
  }

  /** Removes every sample of `kind`, and clears crash `reportId` memory when purging crashes. */
  purge(kind: TelemetryKind): void {
    for (let i = this.samples.length - 1; i >= 0; i -= 1) {
      if (this.samples[i]?.kind === kind) this.samples.splice(i, 1);
    }
    if (kind === 'crash') this.seenReportIds.clear();
  }
}
