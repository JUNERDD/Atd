import type { TFunction } from 'i18next';
import { Activity, Bug, Gauge, Puzzle, type LucideIcon } from 'lucide-react';
import {
  TELEMETRY_METRICS,
  needsAdvancedConsent,
  type TelemetryKind,
  type TelemetryMetric,
  type TelemetryRecord,
} from '@atd/agent-contracts';

export const CHANNEL_ICONS = {
  usage: Activity,
  performance: Gauge,
  advanced: Puzzle,
  crash: Bug,
} as const satisfies Record<TelemetryKind, LucideIcon>;

type SettingsT = TFunction<'settings'>;

export function metricTitle(metric: TelemetryMetric, t: SettingsT) {
  return t(`telemetry.preview.metrics.${metric}`);
}

const WITH_NOTES = [
  'activation',
  'active_day',
  'service_memory',
  'service_cpu',
  'inference_duration',
  'first_output',
  'first_text',
  'settings_navigation',
  'automation_result',
  'command_launch',
  'command_result',
  'memory_review',
  'answer_action',
  'native_approval',
  'update_download',
] as const satisfies readonly TelemetryMetric[];

export function metricNote(metric: TelemetryMetric, t: SettingsT) {
  if (needsAdvancedConsent(metric)) return t('telemetry.preview.advancedTiming');
  const key = WITH_NOTES.find((item) => item === metric);
  return key ? t(`telemetry.preview.metricNotes.${key}`) : '';
}

export function metricBuckets(metric: TelemetryMetric, t: SettingsT) {
  return TELEMETRY_METRICS[metric].buckets.map((bucket) => {
    let label = t(`telemetry.preview.buckets.${bucket}`);
    if (metric === 'command_launch' && bucket === 'task') label = t('telemetry.preview.asTask');
    if (metric === 'macos' && bucket === 'later') label = t('telemetry.preview.newerMacOS');
    if (metric === 'native_crash' && bucket === 'app') label = t('telemetry.preview.atdApp');
    if (metric === 'native_approval' && bucket === 'denied')
      label = t('telemetry.preview.buckets.cancelled');
    return { bucket, label };
  });
}

/** The local date distinguishes two days in page history. It never joins the outgoing payload. */
export function sampleId(sample: TelemetryRecord) {
  return `${sample.day}/${sample.metric}`;
}

function dayFormat(locale: string) {
  return new Intl.DateTimeFormat(locale, {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
  });
}

function formatSampleDay(day: string, format: Intl.DateTimeFormat) {
  const date = new Date(day);
  return Number.isFinite(date.getTime()) ? format.format(date) : day;
}

export function sampleDescription(sample: TelemetryRecord, locale: string, t: SettingsT) {
  return t('telemetry.preview.samples.recorded', {
    category: t(`telemetry.${sample.kind}.title`),
    date: formatSampleDay(sample.day, dayFormat(locale)),
  });
}

export function recentSamples(samples: readonly TelemetryRecord[], locale: string, t: SettingsT) {
  const format = dayFormat(locale);
  return samples.map((sample) => {
    const title = metricTitle(sample.metric, t);
    const kind = t(`telemetry.${sample.kind}.title`);
    const count = Object.values(sample.counts).reduce((total, value) => total + value, 0);
    const description = `${kind} · ${t('telemetry.preview.samples.total', { count })}`;
    const day = formatSampleDay(sample.day, format);
    const labels = metricBuckets(sample.metric, t)
      .filter(({ bucket }) => sample.counts[bucket] !== undefined)
      .flatMap(({ bucket, label }) => [bucket, label]);
    const searchText = [title, description, day, sample.day, sample.metric, ...labels]
      .join(' ')
      .toLowerCase();
    return { sample, title, description, day, searchText };
  });
}
