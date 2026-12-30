import {
  errorMessage,
  parse,
  TelemetryStatusResponseSchema,
  type AppLanguage,
  type RendererTelemetryEventRequest,
  type ShellTelemetryEvent,
  type TelemetryDurationBucket,
  type TelemetryErrorCategory,
  type TelemetryKind,
  type TelemetryNonEmptyErrorCategory,
  type TelemetryPluginSource,
  type TelemetryRecord,
  type TelemetryStatusResponse,
  type TelemetrySurface,
  type TelemetryTaskStatus,
  type TelemetryTriggerKind,
  type UserSettings,
} from '@atd/agent-contracts';
import type { Logger } from '../logging.js';
import { systemLanguage } from '../settings/language.js';
import type { SettingsStore } from '../settings/store.js';
import {
  buildTelemetryRecord,
  rendererEventToDraft,
  shellEventToDraft,
  type TelemetryRecordDraft,
} from './drafts.js';
import {
  raceAbort,
  TELEMETRY_EXPORT_TIMEOUT_MS,
  TELEMETRY_SHUTDOWN_TIMEOUT_MS,
  TelemetryExporter,
} from './exporter.js';
import {
  evaluateTelemetryEnvironment,
  resolveTelemetryHostMetadata,
  TELEMETRY_ALLOWED_FIELDS,
  type TelemetryEnvironment,
  type TelemetryHostMetadata,
} from './policy.js';
import { RecentTelemetryRing } from './recent-ring.js';
import { TelemetryStorage } from './storage.js';

const BACKGROUND_FLUSH_INTERVAL_MS = 60_000;
const FLUSH_BATCH_THRESHOLD = 20;

export interface TelemetryServiceDeps {
  dataDir: string;
  settings: SettingsStore;
  isDevelopment: boolean;
  buildId: string | undefined;
  log: Logger;
  fetchImpl?: typeof fetch;
}

/**
 * Single-point local telemetry engine for the agent service. Owns env veto gates, 24h daily token
 * lifecycle, bounded spool, in-memory preview ring, immediate opt-out purging, and bounded export.
 */
export class TelemetryService {
  private readonly storage: TelemetryStorage;
  private readonly exporter: TelemetryExporter;
  private readonly ring = new RecentTelemetryRing();
  private readonly pendingRecords = new Set<Promise<boolean>>();
  private readonly unsubscribeSettings: () => void;
  private flushTimer: NodeJS.Timeout | null = null;
  private stopping = false;

  private constructor(
    private readonly deps: TelemetryServiceDeps,
    private readonly host: TelemetryHostMetadata,
    private readonly defaultLanguage: AppLanguage,
    storage: TelemetryStorage,
    initialRecords: readonly TelemetryRecord[],
  ) {
    this.storage = storage;
    this.exporter = new TelemetryExporter(deps.fetchImpl);
    this.ring.seed(initialRecords);
    this.unsubscribeSettings = deps.settings.onChange((next, previous) =>
      this.handleSettingsChange(next, previous),
    );
    this.flushTimer = setInterval(() => {
      if (this.stopping) return;
      void this.flush().catch((error: unknown) =>
        this.deps.log.debug('Background telemetry flush skipped.', { error: errorMessage(error) }),
      );
    }, BACKGROUND_FLUSH_INTERVAL_MS);
    this.flushTimer.unref();
  }

  static async create(deps: TelemetryServiceDeps): Promise<TelemetryService> {
    const [host, defaultLanguage] = await Promise.all([
      resolveTelemetryHostMetadata(deps.buildId),
      systemLanguage().catch((): AppLanguage => 'en'),
    ]);
    const storage = new TelemetryStorage(deps.dataDir);
    const current = deps.settings.current().settings;
    const initialRecords = await storage
      .load(Date.now(), {
        usage: current.telemetryUsageEnabled,
        crash: current.telemetryCrashEnabled,
      })
      .catch((error: unknown): readonly TelemetryRecord[] => {
        deps.log.warn('Telemetry spool could not be loaded; starting empty.', {
          error: errorMessage(error),
        });
        return [];
      });
    return new TelemetryService(deps, host, defaultLanguage, storage, initialRecords);
  }

  async getStatus(): Promise<TelemetryStatusResponse> {
    if (this.pendingRecords.size > 0) await Promise.allSettled(this.pendingRecords);
    await this.storage.settled();
    const { telemetryUsageEnabled: usageEnabled, telemetryCrashEnabled: crashEnabled } =
      this.deps.settings.current().settings;
    const env = this.evaluateEnvironment();
    const allowRecording = env.effectiveDisabledReason === null || env.debugLocalOnly;
    const effectiveUsageActive = allowRecording && usageEnabled;
    const effectiveCrashActive = allowRecording && crashEnabled;
    return parse(TelemetryStatusResponseSchema, {
      usageEnabled,
      crashEnabled,
      effectiveUsageActive,
      effectiveCrashActive,
      debugLocalOnly: env.debugLocalOnly,
      effectiveDisabledReason: env.effectiveDisabledReason,
      endpointHost: env.endpointHost,
      allowedFields: [...TELEMETRY_ALLOWED_FIELDS],
      recentSamples: this.ring.visibleFor(effectiveUsageActive, effectiveCrashActive),
    });
  }

  recordSessionStarted(): Promise<boolean> {
    return this.recordSafe({ kind: 'usage', event: 'app.session_started', properties: {} });
  }

  recordTaskFinished(properties: {
    triggerKind: TelemetryTriggerKind;
    status: TelemetryTaskStatus;
    errorCategory: TelemetryErrorCategory;
    durationBucket: TelemetryDurationBucket;
  }): Promise<boolean> {
    return this.recordSafe({ kind: 'usage', event: 'task.finished', properties });
  }

  recordPluginInstalled(source: TelemetryPluginSource): Promise<boolean> {
    return this.recordSafe({ kind: 'usage', event: 'plugin.installed', properties: { source } });
  }

  recordErrorCaptured(
    surface: TelemetrySurface,
    errorCategory: TelemetryNonEmptyErrorCategory,
  ): Promise<boolean> {
    return this.recordSafe({
      kind: 'crash',
      event: 'error.captured',
      properties: { surface, errorCategory },
    });
  }

  recordRendererEvent(request: RendererTelemetryEventRequest): Promise<boolean> {
    return this.recordSafe(rendererEventToDraft(request));
  }

  async recordShellBatch(events: readonly ShellTelemetryEvent[]): Promise<number> {
    let accepted = 0;
    for (const item of events) {
      const { draft, host } = shellEventToDraft(item);
      if (await this.recordSafe(draft, host)) accepted += 1;
    }
    return accepted;
  }

  async flush(options?: { timeoutMs?: number; signal?: AbortSignal }): Promise<void> {
    const env = this.evaluateEnvironment();
    if (env.effectiveDisabledReason !== null || env.debugLocalOnly || !env.endpointUrl) return;
    const timeoutMs = options?.timeoutMs ?? TELEMETRY_EXPORT_TIMEOUT_MS;
    await Promise.allSettled([
      this.flushKind('usage', env.endpointUrl, timeoutMs, options?.signal),
      this.flushKind('crash', env.endpointUrl, timeoutMs, options?.signal),
    ]);
  }

  /**
   * Flushes pending telemetry before `systemProxy.close()` under a hard 1.5 s ceiling. Unsent
   * records stay in the bounded spool so shutdown never blocks endpoint/lock release.
   */
  async shutdown(): Promise<void> {
    this.stopping = true;
    this.unsubscribeSettings();
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
      this.exporter.abortAll();
    }, TELEMETRY_SHUTDOWN_TIMEOUT_MS);
    try {
      if (this.pendingRecords.size > 0) {
        await raceAbort(Promise.allSettled(this.pendingRecords), controller.signal);
      }
      await raceAbort(
        this.flush({ timeoutMs: TELEMETRY_SHUTDOWN_TIMEOUT_MS, signal: controller.signal }),
        controller.signal,
      );
      await raceAbort(this.storage.settled(), controller.signal);
    } catch {
      // Shutdown flush is best-effort; unsent records remain in the bounded spool.
    } finally {
      clearTimeout(timer);
      this.exporter.abortAll();
    }
  }

  private evaluateEnvironment(): TelemetryEnvironment {
    return evaluateTelemetryEnvironment({
      isDevelopment: this.deps.isDevelopment,
      buildId: this.deps.buildId,
    });
  }

  private isKindEnabled(kind: TelemetryKind): boolean {
    const current = this.deps.settings.current().settings;
    return kind === 'usage' ? current.telemetryUsageEnabled : current.telemetryCrashEnabled;
  }

  private canExportKind(kind: TelemetryKind): boolean {
    const env = this.evaluateEnvironment();
    return (
      env.effectiveDisabledReason === null &&
      !env.debugLocalOnly &&
      env.endpointUrl !== null &&
      this.isKindEnabled(kind)
    );
  }

  private async handleSettingsChange(next: UserSettings, previous: UserSettings): Promise<void> {
    const purges: Promise<void>[] = [];
    const purgeIfOff = (kind: TelemetryKind, enabled: boolean, wasEnabled: boolean) => {
      if (enabled) return;
      if (!wasEnabled && !this.ring.has(kind) && this.storage.pendingCount(kind) === 0) return;
      this.exporter.abort(kind);
      this.ring.purge(kind);
      purges.push(this.storage.purgeKind(kind, Date.now()));
    };
    purgeIfOff('usage', next.telemetryUsageEnabled, previous.telemetryUsageEnabled);
    purgeIfOff('crash', next.telemetryCrashEnabled, previous.telemetryCrashEnabled);
    if (purges.length > 0) await Promise.allSettled(purges);
  }

  private recordSafe(
    draft: TelemetryRecordDraft,
    hostOverride?: TelemetryHostMetadata,
  ): Promise<boolean> {
    const task = this.record(draft, hostOverride).catch((error: unknown) => {
      this.deps.log.debug('Telemetry record skipped.', { error: errorMessage(error) });
      return false;
    });
    this.pendingRecords.add(task);
    void task.finally(() => {
      this.pendingRecords.delete(task);
    });
    return task;
  }

  private async record(
    draft: TelemetryRecordDraft,
    hostOverride?: TelemetryHostMetadata,
  ): Promise<boolean> {
    const env = this.evaluateEnvironment();
    if (env.effectiveDisabledReason !== null && !env.debugLocalOnly) return false;
    if (!this.isKindEnabled(draft.kind)) return false;

    const reportId = draft.event === 'crash.ips_summary' ? draft.properties.reportId : null;
    if (reportId !== null && !this.ring.reserveReportId(reportId)) return false;

    const nowMs = Date.now();
    const expectedGen = this.storage.generation(draft.kind);
    let stored = false;
    try {
      let dailyToken: string | undefined;
      if (draft.kind === 'usage') {
        const token = await this.storage.getOrRotateDailyToken(nowMs, expectedGen);
        if (!token) return false;
        dailyToken = token;
      }
      if (!this.isKindEnabled(draft.kind) || expectedGen !== this.storage.generation(draft.kind)) {
        return false;
      }

      const record = buildTelemetryRecord({
        draft,
        host: hostOverride ?? this.host,
        language: this.deps.settings.current().settings.language ?? this.defaultLanguage,
        dailyToken,
        nowMs,
      });
      stored = await this.storage.appendRecord(record, nowMs, expectedGen);
      if (!stored) return false;
      if (!this.isKindEnabled(draft.kind) || expectedGen !== this.storage.generation(draft.kind)) {
        return false;
      }

      this.ring.push(record);
      if (
        !this.stopping &&
        this.canExportKind(draft.kind) &&
        this.storage.pendingCount(draft.kind) >= FLUSH_BATCH_THRESHOLD
      ) {
        void this.flush().catch((error: unknown) =>
          this.deps.log.debug('Threshold telemetry flush skipped.', { error: errorMessage(error) }),
        );
      }
      return true;
    } finally {
      if (reportId !== null && !stored) this.ring.releaseReportId(reportId);
    }
  }

  private async flushKind(
    kind: TelemetryKind,
    endpointUrl: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.exporter.waitIdle(kind, signal);
    if (signal?.aborted || !this.canExportKind(kind)) return;
    const records = await this.storage.snapshotPending(kind, Date.now());
    if (records.length === 0 || signal?.aborted || !this.canExportKind(kind)) return;
    await this.exporter.exportKind({
      kind,
      endpointUrl,
      records,
      canContinue: () => this.canExportKind(kind),
      onDropIds: (ids) => this.storage.removeByIds(ids, Date.now()),
      timeoutMs,
      signal,
    });
  }
}
