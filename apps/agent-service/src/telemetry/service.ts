import {
  parse,
  TELEMETRY_KINDS,
  TELEMETRY_METRICS,
  TelemetryStatusResponseSchema,
  type RendererTelemetryEventRequest,
  type ShellTelemetryEvent,
  type TelemetryKind,
  type TelemetryMetric,
  type TelemetryStatusResponse,
  type UserSettings,
  needsAdvancedConsent,
} from '@atd/agent-contracts';
import type { Logger } from '../logging.js';
import type { SettingsStore } from '../settings/store.js';
import { TelemetryExporter } from './exporter.js';
import { captureObservation, ResourceSampler, type TelemetryObservation } from './observation.js';
import { evaluateTelemetryEnvironment, TELEMETRY_ALLOWED_FIELDS } from './policy.js';
import { TelemetryStorage } from './storage.js';
import { forgetRunTracking } from './task-hooks.js';

export interface TelemetryServiceDeps {
  dataDir: string;
  settings: SettingsStore;
  isDevelopment: boolean;
  buildId: string | undefined;
  log: Logger;
  fetchImpl?: typeof fetch;
}

function switches(settings: UserSettings) {
  return {
    usage: settings.telemetryUsageEnabled,
    performance: settings.telemetryPerformanceEnabled,
    advanced: settings.telemetryAdvancedEnabled,
    crash: settings.telemetryCrashEnabled,
  };
}

export class TelemetryService {
  private readonly storage: TelemetryStorage;
  private readonly exporter: TelemetryExporter;
  private readonly sampler = new ResourceSampler();
  private readonly unsubscribe: () => void;
  private timer: NodeJS.Timeout | undefined;
  private stopping = false;
  private readonly session: TelemetryObservation | undefined;
  private readonly lastGrant: Record<TelemetryKind, number> = {
    usage: 0,
    advanced: 0,
    performance: 0,
    crash: 0,
  };

  private constructor(
    private readonly deps: TelemetryServiceDeps,
    storage: TelemetryStorage,
  ) {
    this.storage = storage;
    for (const kind of TELEMETRY_KINDS) this.lastGrant[kind] = storage.since[kind] ?? 0;
    this.exporter = new TelemetryExporter(deps.fetchImpl);
    this.unsubscribe = deps.settings.onChange((next, previous) => this.apply(next, previous));
    this.session = this.capture();
  }

  static async create(deps: TelemetryServiceDeps) {
    const env = evaluateTelemetryEnvironment(deps);
    const { settings, revision } = deps.settings.current();
    const storage = new TelemetryStorage(deps.dataDir, env.debugLocalOnly, deps.log, revision);
    const enabled = switches(settings);
    if (env.effectiveDisabledReason && !env.debugLocalOnly)
      for (const kind of TELEMETRY_KINDS) enabled[kind] = false;
    await storage.load(enabled);
    const service = new TelemetryService(deps, storage);
    await service.apply(deps.settings.current().settings);
    return service;
  }

  private permitted() {
    const env = evaluateTelemetryEnvironment(this.deps);
    return env.effectiveDisabledReason === null || env.debugLocalOnly;
  }

  private async apply(current: UserSettings, previous?: UserSettings) {
    const next = switches(current);
    const allowed = this.permitted();
    const purges: Promise<void>[] = [];
    let changed = !previous;
    for (const kind of TELEMETRY_KINDS) {
      const since = this.storage.since[kind];
      if (!next[kind] || !allowed) {
        if (since === null) continue;
        changed = true;
        this.exporter.abort(kind);
        purges.push(this.storage.purge(kind));
        forgetRunTracking(this, kind);
        if (kind === 'performance') this.sampler.stop();
      } else if (since === null) {
        changed = true;
        this.lastGrant[kind] = Math.max(Date.now(), this.lastGrant[kind] + 1);
        this.storage.since[kind] = this.lastGrant[kind];
        if (kind === 'usage' && previous && !previous.telemetryUsageEnabled)
          this.storage.milestone('opt_in');
      }
    }
    // A settings write also advances the local revision used to reject stale grants at restart.
    if (!changed) {
      if (TELEMETRY_KINDS.some((kind) => this.storage.since[kind]))
        await this.storage.save(this.deps.settings.current().revision);
      return;
    }
    const observation = this.capture();
    if (observation?.active('performance')) this.sampler.start(observation);
    if (!observation) {
      clearTimeout(this.timer);
      this.timer = undefined;
    } else this.schedule();
    await Promise.all([...purges, this.storage.save(this.deps.settings.current().revision)]);
  }

  private schedule() {
    if (this.stopping || this.timer) return;
    this.timer = setTimeout(
      () => {
        this.timer = undefined;
        void this.flush().finally(() => {
          if (TELEMETRY_KINDS.some((k) => this.storage.since[k])) this.schedule();
        });
      },
      15_000 + Math.random() * 30_000,
    ).unref();
  }

  capture(): TelemetryObservation | undefined {
    if (this.stopping || !TELEMETRY_KINDS.some((k) => this.storage.since[k]) || !this.permitted())
      return;
    return captureObservation(
      this.storage.since,
      () => !this.stopping && this.permitted(),
      (m, b) => this.add(m, b),
    );
  }

  private add(metric: TelemetryMetric, bucket: string): boolean {
    if (!this.storage.add(metric, bucket)) return false;
    if (metric === 'task_accepted' || metric === 'panel_opened') {
      this.storage.activeDay(this.capture());
      this.storage.milestone(metric === 'task_accepted' ? 'first_task' : 'first_panel');
    }
    if (metric === 'task_result' && bucket === 'completed') this.storage.milestone('first_success');
    return true;
  }

  recordSessionStarted() {
    this.session?.observe('service_started', 'count');
  }

  recordRendererEvent(event: RendererTelemetryEventRequest, occurredAtMs: number): boolean {
    const since = this.storage.since[event.kind];
    if (
      this.stopping ||
      !since ||
      occurredAtMs < since ||
      occurredAtMs > Date.now() ||
      !this.permitted()
    )
      return false;
    switch (event.event) {
      case 'panel.opened':
        return this.add('panel_opened', event.entry);
      case 'onboarding.completed':
        return this.add('onboarding_completed', 'count');
      case 'error.captured':
        return this.add('renderer_error', event.errorCategory);
      case 'settings_navigation':
      case 'memory_proposal':
      case 'answer_action':
      case 'view_open':
        return this.add(event.event, event.bucket);
    }
  }

  recordShellBatch(events: readonly ShellTelemetryEvent[]): number {
    if (this.stopping || !this.permitted()) return 0;
    let accepted = 0;
    for (const item of events) {
      const { event, bucket, sinceMs } = item;
      if ('advancedSinceMs' in item && item.advancedSinceMs !== this.storage.since.advanced)
        continue;
      const kind = TELEMETRY_METRICS[event].kind;
      if (sinceMs === this.storage.since[kind] && this.add(event, bucket)) accepted++;
    }
    return accepted;
  }

  getStatus(): TelemetryStatusResponse {
    const enabled = switches(this.deps.settings.current().settings);
    const env = evaluateTelemetryEnvironment(this.deps);
    const active = this.permitted() && !this.stopping;
    const since = (kind: TelemetryKind) =>
      active && enabled[kind] ? this.storage.since[kind] : null;
    return parse(TelemetryStatusResponseSchema, {
      usageEnabled: enabled.usage,
      performanceEnabled: enabled.performance,
      advancedEnabled: enabled.advanced,
      crashEnabled: enabled.crash,
      effectiveUsageActive: !!since('usage'),
      effectivePerformanceActive: !!since('performance'),
      effectiveAdvancedActive: !!since('advanced'),
      effectiveCrashActive: !!since('crash'),
      usageSinceMs: since('usage'),
      performanceSinceMs: since('performance'),
      advancedSinceMs: since('advanced'),
      crashSinceMs: since('crash'),
      debugLocalOnly: env.debugLocalOnly,
      effectiveDisabledReason: env.effectiveDisabledReason,
      endpointHost: env.endpointHost,
      allowedFields: [...TELEMETRY_ALLOWED_FIELDS],
      recentSamples: this.storage
        .samples()
        .filter(
          (row) => since(row.kind) && (!needsAdvancedConsent(row.metric) || since('advanced')),
        ),
    });
  }

  async flush() {
    if (this.stopping || !evaluateTelemetryEnvironment(this.deps).endpointUrl) {
      this.storage.prune();
      return;
    }
    const row = await this.storage.prepare();
    const env = evaluateTelemetryEnvironment(this.deps);
    if (
      !row ||
      this.stopping ||
      !env.endpointUrl ||
      env.debugLocalOnly ||
      env.effectiveDisabledReason ||
      !this.storage.stillPending(row, this.deps.settings.current().revision) ||
      (needsAdvancedConsent(row.metric) && !this.storage.since.advanced) ||
      !this.storage.since[row.kind]
    )
      return;
    if (await this.exporter.send(row, env.endpointUrl)) await this.storage.discard(row);
  }

  async shutdown() {
    this.session?.observe('service_stopped', 'count');
    this.stopping = true;
    this.unsubscribe();
    this.sampler.stop();
    this.exporter.abort();
    clearTimeout(this.timer);
    // Never expose the time the user quit by forcing a final network request.
    await Promise.race([
      this.storage.save(),
      new Promise<void>((resolve) => setTimeout(resolve, 1500).unref()),
    ]);
  }
}
