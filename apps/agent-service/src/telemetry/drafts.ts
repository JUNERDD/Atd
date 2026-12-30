import { randomUUID } from 'node:crypto';
import {
  parse,
  TelemetryRecordSchema,
  type AppLanguage,
  type RendererTelemetryEventRequest,
  type ShellTelemetryEvent,
  type TelemetryDurationBucket,
  type TelemetryErrorCategory,
  type TelemetryNonEmptyErrorCategory,
  type TelemetryPluginSource,
  type TelemetryRecord,
  type TelemetrySurface,
  type TelemetryTaskStatus,
  type TelemetryTriggerKind,
} from '@atd/agent-contracts';
import type { TelemetryHostMetadata } from './policy.js';

export type TelemetryRecordDraft =
  | { kind: 'usage'; event: 'app.session_started'; properties: Record<string, never> }
  | { kind: 'usage'; event: 'shell.started'; properties: Record<string, never> }
  | { kind: 'usage'; event: 'onboarding.completed'; properties: Record<string, never> }
  | {
      kind: 'usage';
      event: 'panel.opened';
      properties: {
        entry: Extract<TelemetryRecord, { event: 'panel.opened' }>['properties']['entry'];
      };
    }
  | {
      kind: 'usage';
      event: 'task.finished';
      properties: {
        triggerKind: TelemetryTriggerKind;
        status: TelemetryTaskStatus;
        errorCategory: TelemetryErrorCategory;
        durationBucket: TelemetryDurationBucket;
      };
    }
  | {
      kind: 'usage';
      event: 'plugin.installed';
      properties: { source: TelemetryPluginSource };
    }
  | {
      kind: 'crash';
      event: 'error.captured';
      properties: { surface: TelemetrySurface; errorCategory: TelemetryNonEmptyErrorCategory };
    }
  | { kind: 'crash'; event: 'shell.webcontent_recovered'; properties: Record<string, never> }
  | {
      kind: 'crash';
      event: 'crash.ips_summary';
      properties: Extract<TelemetryRecord, { event: 'crash.ips_summary' }>['properties'];
    };

/** Converts a validated renderer intake request into a closed telemetry draft. */
export function rendererEventToDraft(request: RendererTelemetryEventRequest): TelemetryRecordDraft {
  switch (request.event) {
    case 'onboarding.completed':
      return { kind: 'usage', event: 'onboarding.completed', properties: {} };
    case 'panel.opened':
      return { kind: 'usage', event: 'panel.opened', properties: { entry: request.entry } };
    case 'plugin.installed':
      return { kind: 'usage', event: 'plugin.installed', properties: { source: request.source } };
    case 'error.captured':
      return {
        kind: 'crash',
        event: 'error.captured',
        properties: { surface: request.surface, errorCategory: request.errorCategory },
      };
  }
}

/** Converts a validated macOS shell event into a closed draft plus its shell-supplied host fields. */
export function shellEventToDraft(item: ShellTelemetryEvent): {
  draft: TelemetryRecordDraft;
  host: TelemetryHostMetadata;
} {
  const host: TelemetryHostMetadata = {
    appVersion: item.appVersion,
    buildVersion: item.buildVersion,
    osVersion: item.osVersion,
    arch: item.arch,
  };
  switch (item.event) {
    case 'shell.started':
      return { draft: { kind: 'usage', event: 'shell.started', properties: {} }, host };
    case 'shell.webcontent_recovered':
      return {
        draft: { kind: 'crash', event: 'shell.webcontent_recovered', properties: {} },
        host,
      };
    case 'crash.ips_summary':
      return {
        host,
        draft: {
          kind: 'crash',
          event: 'crash.ips_summary',
          properties: {
            reportId: item.reportId,
            processName: item.processName,
            ...(item.exceptionType !== undefined ? { exceptionType: item.exceptionType } : {}),
            ...(item.signal !== undefined ? { signal: item.signal } : {}),
            ...(item.terminationNamespace !== undefined
              ? { terminationNamespace: item.terminationNamespace }
              : {}),
            ...(item.terminationCode !== undefined
              ? { terminationCode: item.terminationCode }
              : {}),
            frames: item.frames,
          },
        },
      };
  }
}

/** Assembles and validates a complete `TelemetryRecord`; `dailyToken` is omitted on crash events. */
export function buildTelemetryRecord(options: {
  draft: TelemetryRecordDraft;
  host: TelemetryHostMetadata;
  language: AppLanguage;
  dailyToken: string | undefined;
  nowMs: number;
}): TelemetryRecord {
  const { draft, host, language, dailyToken, nowMs } = options;
  return parse(TelemetryRecordSchema, {
    schemaVersion: 1 as const,
    id: randomUUID(),
    timestamp: new Date(nowMs).toISOString(),
    appVersion: host.appVersion,
    buildVersion: host.buildVersion,
    osVersion: host.osVersion,
    arch: host.arch,
    language,
    kind: draft.kind,
    ...(draft.kind === 'usage' && dailyToken !== undefined ? { dailyToken } : {}),
    event: draft.event,
    properties: draft.properties,
  });
}
