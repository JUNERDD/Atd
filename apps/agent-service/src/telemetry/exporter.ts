import {
  parse,
  TELEMETRY_MAX_BATCH_BYTES,
  TELEMETRY_MAX_BATCH_EVENTS,
  TelemetryExportBatchSchema,
  TelemetryRecordSchema,
  type TelemetryExportBatch,
  type TelemetryKind,
  type TelemetryRecord,
} from '@atd/agent-contracts';

export const TELEMETRY_EXPORT_TIMEOUT_MS = 10_000;
export const TELEMETRY_SHUTDOWN_TIMEOUT_MS = 1_500;

/** Awaits `promise`, resolving early if `signal` aborts so shutdown stays bounded. */
export function raceAbort(promise: Promise<unknown>, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return Promise.race([
    promise.then(
      () => undefined,
      () => undefined,
    ),
    new Promise<void>((resolve) => {
      signal.addEventListener('abort', () => resolve(), { once: true });
    }),
  ]);
}

export interface PreparedTelemetryBatch {
  batch: TelemetryExportBatch;
  body: string;
  ids: string[];
}

export interface ChunkedTelemetryRecords {
  batches: PreparedTelemetryBatch[];
  droppedIds: string[];
}

/**
 * Validates and packs records into outbound batches constrained by both
 * `TELEMETRY_MAX_BATCH_EVENTS` (50) and serialized UTF-8 `TELEMETRY_MAX_BATCH_BYTES` (32 KiB).
 * Records that fail validation or individually exceed the byte ceiling are returned in `droppedIds`.
 */
export function chunkTelemetryRecords(
  records: readonly TelemetryRecord[],
  sentAt = new Date().toISOString(),
): ChunkedTelemetryRecords {
  const batches: PreparedTelemetryBatch[] = [];
  const droppedIds: string[] = [];
  let current: TelemetryRecord[] = [];
  let currentBody = '';

  const flushCurrent = () => {
    if (current.length === 0) return;
    const batch = parse(TelemetryExportBatchSchema, {
      schemaVersion: 1,
      sentAt,
      events: current,
    });
    batches.push({
      batch,
      body: currentBody,
      ids: current.map((event) => event.id),
    });
    current = [];
    currentBody = '';
  };

  for (const item of records) {
    let validated: TelemetryRecord;
    try {
      validated = parse(TelemetryRecordSchema, item);
    } catch {
      if (typeof item.id === 'string' && item.id) droppedIds.push(item.id);
      continue;
    }

    const singleCandidate = JSON.stringify({
      schemaVersion: 1,
      sentAt,
      events: [validated],
    });
    if (Buffer.byteLength(singleCandidate, 'utf8') > TELEMETRY_MAX_BATCH_BYTES) {
      droppedIds.push(validated.id);
      continue;
    }

    if (current.length >= TELEMETRY_MAX_BATCH_EVENTS) {
      flushCurrent();
    }

    if (current.length === 0) {
      current = [validated];
      currentBody = singleCandidate;
      continue;
    }

    const nextEvents = [...current, validated];
    const nextBody = JSON.stringify({
      schemaVersion: 1,
      sentAt,
      events: nextEvents,
    });
    if (Buffer.byteLength(nextBody, 'utf8') > TELEMETRY_MAX_BATCH_BYTES) {
      flushCurrent();
      current = [validated];
      currentBody = singleCandidate;
      continue;
    }

    current = nextEvents;
    currentBody = nextBody;
  }

  flushCurrent();
  return { batches, droppedIds };
}

export interface ExportKindOptions {
  kind: TelemetryKind;
  endpointUrl: string;
  records: readonly TelemetryRecord[];
  canContinue: () => boolean;
  onDropIds: (ids: ReadonlySet<string>) => Promise<void>;
  timeoutMs: number;
  signal?: AbortSignal | undefined;
}

/**
 * Sends bounded `usage` and `crash` batches separately over global `fetch` (inheriting
 * `network/system-proxy.ts`) with per-kind abort controllers so opting out of one category
 * cancels only that category's in-flight HTTP request.
 */
export class TelemetryExporter {
  private readonly controllers: Record<TelemetryKind, AbortController | null> = {
    usage: null,
    crash: null,
  };
  private readonly active: Record<TelemetryKind, Promise<void> | null> = {
    usage: null,
    crash: null,
  };

  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  /** Immediately aborts any in-flight HTTP export for `kind`. */
  abort(kind: TelemetryKind): void {
    const controller = this.controllers[kind];
    if (controller) {
      controller.abort();
      this.controllers[kind] = null;
    }
  }

  /** Immediately aborts all in-flight HTTP exports. */
  abortAll(): void {
    this.abort('usage');
    this.abort('crash');
  }

  /** Waits for an in-flight export of `kind` to settle, stopping early if `signal` aborts. */
  async waitIdle(kind: TelemetryKind, signal?: AbortSignal): Promise<void> {
    const existing = this.active[kind];
    if (!existing) return;
    if (!signal) {
      await existing;
      return;
    }
    if (signal.aborted) return;
    await Promise.race([
      existing,
      new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true });
      }),
    ]);
  }

  /** Runs a single serialized export pass for `kind`; concurrent calls for the same kind wait. */
  async exportKind(options: ExportKindOptions): Promise<void> {
    const existing = this.active[options.kind];
    if (existing) {
      await this.waitIdle(options.kind, options.signal);
      return;
    }
    const run = this.runExport(options).finally(() => {
      if (this.active[options.kind] === run) this.active[options.kind] = null;
    });
    this.active[options.kind] = run;
    await run;
  }

  private async runExport(options: ExportKindOptions): Promise<void> {
    const { kind, endpointUrl, records, canContinue, onDropIds, timeoutMs, signal } = options;
    if (records.length === 0 || !canContinue() || signal?.aborted) return;

    const { batches, droppedIds } = chunkTelemetryRecords(records);
    if (droppedIds.length > 0) {
      await onDropIds(new Set(droppedIds));
    }
    if (batches.length === 0) return;

    const controller = new AbortController();
    this.controllers[kind] = controller;
    const signals: AbortSignal[] = [controller.signal, AbortSignal.timeout(timeoutMs)];
    if (signal) signals.push(signal);
    const combinedSignal = AbortSignal.any(signals);

    try {
      for (const prepared of batches) {
        if (combinedSignal.aborted || !canContinue()) break;
        const outcome = await this.postBatch(endpointUrl, prepared.body, combinedSignal);
        if (outcome === 'delivered' || outcome === 'drop') {
          await onDropIds(new Set(prepared.ids));
          continue;
        }
        // Transient failure (`3xx`, `429`, `5xx`, network error, abort): retain in bounded spool.
        break;
      }
    } finally {
      if (this.controllers[kind] === controller) this.controllers[kind] = null;
    }
  }

  private async postBatch(
    endpointUrl: string,
    body: string,
    signal: AbortSignal,
  ): Promise<'delivered' | 'drop' | 'retry'> {
    try {
      const response = await this.fetchImpl(endpointUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        redirect: 'manual',
        signal,
      });
      await response.body?.cancel().catch(() => undefined);
      if (response.status >= 200 && response.status < 300) return 'delivered';
      if (response.status >= 400 && response.status < 500 && response.status !== 429) {
        return 'drop';
      }
      return 'retry';
    } catch {
      return 'retry';
    }
  }
}
