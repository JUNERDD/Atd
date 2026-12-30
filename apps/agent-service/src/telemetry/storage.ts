import { randomBytes } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import {
  parse,
  TELEMETRY_DAILY_TOKEN_TTL_MS,
  TELEMETRY_SPOOL_MAX_BYTES,
  TELEMETRY_SPOOL_TTL_MS,
  TelemetryDailyTokenSchema,
  TelemetryRecordSchema,
  type TelemetryKind,
  type TelemetryRecord,
} from '@atd/agent-contracts';
import { Type, type Static } from 'typebox';
import { atomicWrite, writeTextAtomic } from '../config.js';
import { isErrnoCode } from '../config-lock.js';

const DailyTokenFileSchema = Type.Object(
  {
    version: Type.Literal(1),
    dailyToken: TelemetryDailyTokenSchema,
    rotatedAtMs: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);
type DailyTokenFile = Static<typeof DailyTokenFileSchema>;

function isRecordExpired(record: TelemetryRecord, nowMs: number): boolean {
  const ts = Date.parse(record.timestamp);
  return Number.isNaN(ts) || nowMs - ts > TELEMETRY_SPOOL_TTL_MS;
}

function isTokenFresh(file: DailyTokenFile, nowMs: number): boolean {
  const age = nowMs - file.rotatedAtMs;
  return age >= 0 && age < TELEMETRY_DAILY_TOKEN_TTL_MS;
}

function pruneRecords(
  input: readonly TelemetryRecord[],
  nowMs: number,
): { records: TelemetryRecord[]; lines: string[]; changed: boolean } {
  let changed = false;
  const kept: Array<{ record: TelemetryRecord; line: string; bytes: number }> = [];
  let totalBytes = 0;

  for (const record of input) {
    if (isRecordExpired(record, nowMs)) {
      changed = true;
      continue;
    }
    const line = JSON.stringify(record);
    const bytes = Buffer.byteLength(line, 'utf8') + 1;
    if (bytes > TELEMETRY_SPOOL_MAX_BYTES) {
      changed = true;
      continue;
    }
    kept.push({ record, line, bytes });
    totalBytes += bytes;
  }

  let dropIndex = 0;
  while (totalBytes > TELEMETRY_SPOOL_MAX_BYTES && dropIndex < kept.length) {
    totalBytes -= kept[dropIndex]!.bytes;
    dropIndex += 1;
    changed = true;
  }

  const remaining = dropIndex > 0 ? kept.slice(dropIndex) : kept;
  return {
    records: remaining.map((entry) => entry.record),
    lines: remaining.map((entry) => entry.line),
    changed,
  };
}

/**
 * Isolated local storage for `<dataDir>/telemetry.json` (24h ephemeral usage token) and
 * `<dataDir>/telemetry-spool.jsonl` (7-day, 256 KiB bounded JSONL spool). Never reads or derives
 * from `service.json`, `serviceId`, or the OS keyring.
 */
export class TelemetryStorage {
  readonly tokenFile: string;
  readonly spoolFile: string;
  private chain: Promise<void> = Promise.resolve();
  private records: TelemetryRecord[] = [];
  private cachedToken: DailyTokenFile | null = null;
  private usageGen = 0;
  private crashGen = 0;

  constructor(dataDir: string) {
    this.tokenFile = path.join(dataDir, 'telemetry.json');
    this.spoolFile = path.join(dataDir, 'telemetry-spool.jsonl');
  }

  generation(kind: TelemetryKind): number {
    return kind === 'usage' ? this.usageGen : this.crashGen;
  }

  /** Synchronously invalidates in-flight recording/token writes for `kind` upon opt-out. */
  invalidateKind(kind: TelemetryKind): void {
    if (kind === 'usage') {
      this.usageGen += 1;
      this.cachedToken = null;
    } else {
      this.crashGen += 1;
    }
  }

  pendingCount(kind: TelemetryKind): number {
    let count = 0;
    for (const record of this.records) {
      if (record.kind === kind) count += 1;
    }
    return count;
  }

  /** Resolves once every queued disk read, append, compaction, or purge has settled. */
  settled(): Promise<void> {
    return this.chain;
  }

  /**
   * Loads and prunes existing spooled records without touching `telemetry.json`. Disabled kinds
   * are purged immediately if stale records or a stale daily token file exist on disk.
   */
  load(
    nowMs: number,
    enabled: { usage: boolean; crash: boolean },
  ): Promise<readonly TelemetryRecord[]> {
    return this.enqueue(async () => {
      if (!enabled.usage) {
        this.cachedToken = null;
        await rm(this.tokenFile, { force: true });
      }
      if (!enabled.usage && !enabled.crash) {
        this.records = [];
        await rm(this.spoolFile, { force: true });
        return [];
      }

      let raw: string | null = null;
      try {
        raw = await readFile(this.spoolFile, 'utf8');
      } catch (error) {
        if (!isErrnoCode(error, 'ENOENT')) throw error;
      }

      let hadInvalidLines = false;
      const loaded: TelemetryRecord[] = [];
      if (raw !== null) {
        for (const line of raw.split('\n')) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const parsed = parse(TelemetryRecordSchema, JSON.parse(trimmed));
            if (
              (parsed.kind === 'usage' && !enabled.usage) ||
              (parsed.kind === 'crash' && !enabled.crash)
            ) {
              hadInvalidLines = true;
              continue;
            }
            loaded.push(parsed);
          } catch {
            hadInvalidLines = true;
          }
        }
      }

      const pruned = pruneRecords(loaded, nowMs);
      this.records = pruned.records;
      if (raw !== null && (hadInvalidLines || pruned.changed || pruned.lines.length === 0)) {
        await this.writeSpool(pruned.lines);
      }
      return [...this.records];
    });
  }

  /**
   * Returns the active 24h usage token or rotates a fresh one (`0o600`), only while `expectedGen`
   * still matches `usageGen`. Returns null if usage telemetry was toggled off concurrently.
   */
  getOrRotateDailyToken(nowMs: number, expectedGen: number): Promise<string | null> {
    return this.enqueue(async () => {
      if (expectedGen !== this.usageGen) return null;
      if (this.cachedToken && isTokenFresh(this.cachedToken, nowMs)) {
        return this.cachedToken.dailyToken;
      }
      const existing = await this.readTokenFile();
      if (expectedGen !== this.usageGen) return null;
      if (existing && isTokenFresh(existing, nowMs)) {
        this.cachedToken = existing;
        return existing.dailyToken;
      }
      const fresh: DailyTokenFile = {
        version: 1,
        dailyToken: randomBytes(16).toString('hex'),
        rotatedAtMs: Math.floor(nowMs),
      };
      if (expectedGen !== this.usageGen) return null;
      await atomicWrite(this.tokenFile, fresh, 0o600);
      if (expectedGen !== this.usageGen) {
        await rm(this.tokenFile, { force: true });
        return null;
      }
      this.cachedToken = fresh;
      return fresh.dailyToken;
    });
  }

  /** Validates and appends one record to the bounded `0o600` spool if `expectedGen` still matches. */
  appendRecord(record: TelemetryRecord, nowMs: number, expectedGen: number): Promise<boolean> {
    return this.enqueue(async () => {
      if (expectedGen !== this.generation(record.kind)) return false;
      const validated = parse(TelemetryRecordSchema, record);
      const pruned = pruneRecords([...this.records, validated], nowMs);
      this.records = pruned.records;
      await this.writeSpool(pruned.lines);
      return true;
    });
  }

  /** Prunes stale records and returns a snapshot of pending records for `kind`. */
  snapshotPending(kind: TelemetryKind, nowMs: number): Promise<TelemetryRecord[]> {
    return this.enqueue(async () => {
      const pruned = pruneRecords(this.records, nowMs);
      if (pruned.changed) {
        this.records = pruned.records;
        await this.writeSpool(pruned.lines);
      }
      return this.records.filter((record) => record.kind === kind);
    });
  }

  /** Removes delivered or permanently rejected record IDs from the spool. */
  removeByIds(ids: ReadonlySet<string>, nowMs: number): Promise<void> {
    if (ids.size === 0) return Promise.resolve();
    return this.enqueue(async () => {
      const filtered = this.records.filter((record) => !ids.has(record.id));
      if (filtered.length === this.records.length) return;
      const pruned = pruneRecords(filtered, nowMs);
      this.records = pruned.records;
      await this.writeSpool(pruned.lines);
    });
  }

  /**
   * Immediately invalidates `kind`, removes every spooled record of `kind`, deletes the spool file
   * when empty, and removes `telemetry.json` when purging `usage`.
   */
  purgeKind(kind: TelemetryKind, nowMs: number): Promise<void> {
    this.invalidateKind(kind);
    return this.enqueue(async () => {
      const remaining = this.records.filter((record) => record.kind !== kind);
      const pruned = pruneRecords(remaining, nowMs);
      this.records = pruned.records;
      await this.writeSpool(pruned.lines);
      if (kind === 'usage') {
        this.cachedToken = null;
        await rm(this.tokenFile, { force: true });
      }
    });
  }

  private async readTokenFile(): Promise<DailyTokenFile | null> {
    try {
      const raw = await readFile(this.tokenFile, 'utf8');
      return parse(DailyTokenFileSchema, JSON.parse(raw));
    } catch {
      return null;
    }
  }

  private async writeSpool(lines: readonly string[]): Promise<void> {
    if (lines.length === 0) {
      await rm(this.spoolFile, { force: true });
      return;
    }
    await writeTextAtomic(this.spoolFile, `${lines.join('\n')}\n`, 0o600);
  }

  private enqueue<T>(action: () => Promise<T>): Promise<T> {
    const pending = this.chain.then(action);
    this.chain = pending.then(
      () => undefined,
      () => undefined,
    );
    return pending;
  }
}
