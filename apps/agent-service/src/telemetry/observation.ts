import {
  TELEMETRY_METRICS,
  type TelemetryBucket,
  type TelemetryDurationMetric,
  type TelemetryKind,
  type TelemetryMetric,
  needsAdvancedConsent,
} from '@atd/agent-contracts';
import type { Grants } from './storage.js';

export interface TelemetryObservation {
  active(kind: TelemetryKind): boolean;
  observe<M extends TelemetryMetric>(metric: M, bucket: TelemetryBucket<NoInfer<M>>): void;
  duration(metric: TelemetryDurationMetric, ms: number): void;
}

/** Async completions can only contribute to categories continuously enabled since dispatch. */
export function captureObservation(
  grants: Grants,
  active: (kind: TelemetryKind) => boolean,
  add: (metric: TelemetryMetric, bucket: string) => void,
): TelemetryObservation {
  const initial = { ...grants };
  const current = (kind: TelemetryKind) =>
    initial[kind] !== null && initial[kind] === grants[kind] && active(kind);
  const allowed = (metric: TelemetryMetric) =>
    current(TELEMETRY_METRICS[metric].kind) &&
    (!needsAdvancedConsent(metric) || current('advanced'));
  return {
    active: current,
    observe(metric, bucket) {
      if (allowed(metric)) add(metric, bucket);
    },
    duration(metric, ms) {
      if (!allowed(metric) || !Number.isFinite(ms) || ms < 0) return;
      add(
        metric,
        ms < 250
          ? 'under_250ms'
          : ms < 1000
            ? '250ms_to_1s'
            : ms < 5000
              ? '1s_to_5s'
              : ms < 30000
                ? '5s_to_30s'
                : ms < 120000
                  ? '30s_to_2m'
                  : 'over_2m',
      );
    },
  };
}

/** One service-process sample every 15 minutes, without measuring the system or other apps. */
export class ResourceSampler {
  private timer: NodeJS.Timeout | undefined;
  start(observation: TelemetryObservation) {
    if (this.timer) return;
    let previous = process.cpuUsage();
    let at = performance.now();
    this.timer = setInterval(() => {
      if (!observation.active('performance')) return;
      const now = performance.now();
      const cpu = process.cpuUsage();
      const percent = (cpu.user - previous.user + cpu.system - previous.system) / (10 * (now - at));
      previous = cpu;
      at = now;
      observation.observe(
        'service_cpu',
        percent < 1
          ? 'under_1pct'
          : percent < 10
            ? '1_to_10pct'
            : percent < 50
              ? '10_to_50pct'
              : 'over_50pct',
      );
      const rss = process.memoryUsage.rss() / 1024 / 1024;
      observation.observe(
        'service_memory',
        rss < 128
          ? 'under_128mb'
          : rss < 256
            ? '128_to_256mb'
            : rss < 512
              ? '256_to_512mb'
              : rss < 1024
                ? '512mb_to_1gb'
                : 'over_1gb',
      );
    }, 15 * 60_000).unref();
  }
  stop() {
    clearInterval(this.timer);
    this.timer = undefined;
  }
}
