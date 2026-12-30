import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import {
  parse,
  validTelemetryCounts,
  TELEMETRY_DAILY_LIMIT,
  TELEMETRY_METRICS,
  TELEMETRY_KINDS,
  TELEMETRY_MAX_SUMMARIES,
  TELEMETRY_REPORT_ID_PATTERN,
  TELEMETRY_SPOOL_MAX_BYTES,
  TELEMETRY_SPOOL_TTL_MS,
  TelemetryRecordSchema,
  type TelemetryRecord,
  type TelemetrySubmission,
  type TelemetryKind,
  type TelemetryMetric,
  type TelemetryBucket,
  needsAdvancedConsent,
} from '@atd/agent-contracts';
import { Type, type Static } from 'typebox';
import { atomicWrite } from '../config.js';
import type { TelemetryObservation } from './observation.js';
import type { Logger } from '../logging.js';

const dayMs = 86_400_000;
const closed = { additionalProperties: false } as const;
const start = Type.Union([
  Type.Null(),
  Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
]);
const queuedSchema = Type.Object(
  {
    ...TelemetryRecordSchema.properties,
    reportId: Type.Union([
      Type.Null(),
      Type.String({ pattern: TELEMETRY_REPORT_ID_PATTERN.source }),
    ]),
  },
  closed,
);
const stateSchema = Type.Object(
  {
    version: Type.Literal(3),
    settingsRevision: Type.Integer({ minimum: 0 }),
    localOnly: Type.Boolean(),
    since: Type.Object({ usage: start, advanced: start, performance: start, crash: start }, closed),
    milestones: Type.Array(Type.Enum(TELEMETRY_METRICS.activation.buckets), {
      maxItems: 4,
      uniqueItems: true,
    }),
    records: Type.Array(queuedSchema, { maxItems: TELEMETRY_MAX_SUMMARIES }),
  },
  closed,
);

function dayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function validDay(day: string, now: number): boolean {
  const time = Date.parse(day);
  return (
    Number.isFinite(time) &&
    day === dayOf(time) &&
    time <= now &&
    now - time < TELEMETRY_SPOOL_TTL_MS
  );
}

export type Grants = Record<TelemetryKind, number | null>;

/**
 * One local row per UTC day and metric. Never retain a sequence of actions or bucket arrivals.
 * Grants, settings revisions, activation flags and the aggregation day stay local.
 */
export class TelemetryStorage {
  private readonly file: string;
  private readonly cursor: string;
  private readonly milestones = new Set<TelemetryBucket<'activation'>>();
  private records: Static<typeof queuedSchema>[] = [];
  private chain = Promise.resolve(true);
  private pending: NodeJS.Timeout | undefined;
  readonly since: Grants = { usage: null, performance: null, advanced: null, crash: null };

  constructor(
    private readonly root: string,
    private readonly localOnly: boolean,
    private readonly log: Logger,
    private settingsRevision: number,
  ) {
    this.file = path.join(root, 'telemetry-aggregates.json');
    this.cursor = path.join(root, 'telemetry-crash-cursor.json');
  }

  async load(enabled: Record<TelemetryKind, boolean>): Promise<void> {
    for (const file of ['telemetry.json', 'telemetry-spool.jsonl']) {
      await this.remove(path.join(this.root, file));
    }
    const now = Date.now();
    if (TELEMETRY_KINDS.some((kind) => enabled[kind])) {
      try {
        const raw = await readFile(this.file);
        if (raw.length <= TELEMETRY_SPOOL_MAX_BYTES) {
          const data = parse(stateSchema, JSON.parse(raw.toString('utf8')));
          // A failed purge must not revive old grants after a later re-consent and restart.
          if (
            data.localOnly === this.localOnly &&
            data.settingsRevision === this.settingsRevision
          ) {
            for (const kind of TELEMETRY_KINDS) {
              const since = data.since[kind];
              if (enabled[kind] && since && since <= now) this.since[kind] = since;
            }
            if (this.since.usage) for (const value of data.milestones) this.milestones.add(value);
            const seen = new Set<string>();
            const ids = new Set<string>();
            for (const row of data.records) {
              const { day, kind, metric, counts, reportId } = row;
              const since = this.since[kind];
              if (
                (needsAdvancedConsent(metric) &&
                  (!this.since.advanced || day < dayOf(this.since.advanced))) ||
                !since ||
                !validDay(day, now) ||
                day < dayOf(since) ||
                TELEMETRY_METRICS[metric].kind !== kind ||
                !validTelemetryCounts(metric, counts) ||
                (reportId && ids.has(reportId))
              )
                continue;
              const key = day + metric;
              if (seen.has(key)) continue;
              seen.add(key);
              if (reportId) ids.add(reportId);
              this.records.push(row);
            }
          }
        }
      } catch {
        // Missing, unreadable, or malformed state cannot establish any prior consent interval.
      }
    }
    if (!this.since.crash) await this.remove(this.cursor);
  }

  async purge(kind: TelemetryKind): Promise<void> {
    this.since[kind] = null;
    this.records = this.records.filter(
      (row) => row.kind !== kind && !(kind === 'advanced' && needsAdvancedConsent(row.metric)),
    );
    if (kind === 'usage') this.milestones.clear();
    if (kind === 'crash') await this.remove(this.cursor);
  }

  private async remove(file: string) {
    try {
      await rm(file, { force: true });
    } catch {
      this.log.warn('Could not remove a local telemetry file.');
    }
  }

  private dropExpired(): boolean {
    const now = Date.now();
    const next = this.records.filter((row) => validDay(row.day, now));
    if (next.length === this.records.length) return false;
    this.records = next;
    return true;
  }

  prune(): void {
    if (this.dropExpired()) this.schedule();
  }

  samples(): TelemetryRecord[] {
    this.prune();
    return this.records
      .map(({ day, kind, metric, counts }) => ({ day, kind, metric, counts: { ...counts } }))
      .sort((a, b) => b.day.localeCompare(a.day) || a.metric.localeCompare(b.metric));
  }

  /** Seal a single randomly chosen closed histogram before it can leave the machine. */
  async prepare(): Promise<TelemetrySubmission | undefined> {
    const expired = this.dropExpired();
    const today = dayOf(Date.now());
    const ready = this.records.filter((row) => row.day < today);
    const row = ready[Math.floor(Math.random() * ready.length)];
    if (!row) {
      if (expired) await this.save();
      return;
    }
    row.reportId ??= randomUUID();
    if (!(await this.save())) return;
    if (!validDay(row.day, Date.now())) {
      await this.save();
      return;
    }
    const { kind, metric, counts, reportId } = row;
    return { schemaVersion: 3, kind, metric, counts, reportId };
  }

  /** A grant could have been revoked and re-enabled, or the row expired, during disk I/O. */
  stillPending(report: TelemetrySubmission, settingsRevision: number): boolean {
    if (this.settingsRevision !== settingsRevision) return false;
    const now = Date.now();
    return this.records.some(
      (row) => row.reportId === report.reportId && row.day < dayOf(now) && validDay(row.day, now),
    );
  }

  discard(report: TelemetrySubmission): Promise<boolean> {
    this.records = this.records.filter((record) => record.reportId !== report.reportId);
    return this.save();
  }

  add(metric: TelemetryMetric, bucket: string): boolean {
    const { kind, buckets } = TELEMETRY_METRICS[metric];
    const allowed: readonly string[] = buckets;
    const now = Date.now();
    const since = this.since[kind];
    if (needsAdvancedConsent(metric) && (!this.since.advanced || now < this.since.advanced))
      return false;
    if (!since || now < since || !allowed.includes(bucket)) return false;
    const day = dayOf(now);
    let row = this.records.find((item) => item.day === day && item.metric === metric);
    if (!row) {
      this.prune();
      row = { day, kind, metric, counts: {}, reportId: null };
      this.records.push(row);
    }
    // A clock rollback must never change the contents of a report being retried.
    if (row.reportId) return false;
    const counts = row.counts;
    if (Object.values(counts).reduce((a, b) => a + b, 0) >= TELEMETRY_DAILY_LIMIT) return false;
    counts[bucket] = (counts[bucket] ?? 0) + 1;
    // Stable bucket order also avoids leaking which happened first in a day.
    row.counts = Object.fromEntries(
      allowed.filter((b) => Object.hasOwn(counts, b)).map((b) => [b, counts[b]!]),
    );
    this.schedule();
    return true;
  }

  milestone(value: TelemetryBucket<'activation'>): void {
    if (!this.milestones.has(value) && this.add('activation', value)) this.milestones.add(value);
  }

  /** Count an active day only on a panel open or accepted run, never on a background heartbeat. */
  activeDay(observation: TelemetryObservation | undefined) {
    const since = this.since.usage;
    const now = Date.now();
    if (!since || this.records.some((r) => r.metric === 'active_day' && r.day === dayOf(now)))
      return;
    const age = Math.floor(now / dayMs) - Math.floor(since / dayMs);
    this.add(
      'active_day',
      age === 0
        ? 'day_0'
        : age === 1
          ? 'day_1'
          : age < 7
            ? 'days_2_6'
            : age === 7
              ? 'day_7'
              : age < 30
                ? 'days_8_29'
                : age === 30
                  ? 'day_30'
                  : 'later',
    );
    if (process.arch === 'arm64' || process.arch === 'x64') this.add('architecture', process.arch);
    if (process.platform === 'darwin') {
      const day = dayOf(now);
      execFile('/usr/bin/sw_vers', ['-productVersion'], { timeout: 2000 }, (error, stdout) => {
        if (error || since !== this.since.usage || day !== dayOf(Date.now())) return;
        const major = Number(stdout.trim().split('.')[0]);
        if (Number.isInteger(major))
          observation?.observe(
            'macos',
            major < 26 ? 'before_26' : major === 26 ? 'macos_26' : 'later',
          );
      });
    }
  }

  private schedule() {
    this.pending ??= setTimeout(() => void this.save(), 1000).unref();
  }

  /** Serialize writes and snapshot at execution, so a queued save cannot undo a withdrawal. */
  save(settingsRevision?: number): Promise<boolean> {
    const superseded = settingsRevision !== undefined && settingsRevision !== this.settingsRevision;
    if (settingsRevision !== undefined) this.settingsRevision = settingsRevision;
    clearTimeout(this.pending);
    this.pending = undefined;
    this.chain = this.chain
      .then(async () => {
        if (!TELEMETRY_KINDS.some((kind) => this.since[kind])) {
          await this.remove(this.file);
          return false;
        }
        this.dropExpired();
        const state = {
          version: 3,
          settingsRevision: this.settingsRevision,
          localOnly: this.localOnly,
          since: this.since,
          milestones: [...this.milestones].sort(),
          records: this.records.toSorted(
            (a, b) => a.day.localeCompare(b.day) || a.metric.localeCompare(b.metric),
          ),
        };
        if (Buffer.byteLength(JSON.stringify(state)) > TELEMETRY_SPOOL_MAX_BYTES)
          throw new Error('Telemetry size limit');
        await atomicWrite(this.file, state, 0o600);
        return true;
      })
      .catch(async () => {
        this.log.warn('Local telemetry save failed.');
        if (superseded) await this.remove(this.file);
        return false;
      });
    return this.chain;
  }
}
