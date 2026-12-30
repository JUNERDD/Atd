import { Braces, ChartColumn, FileKey2, type LucideIcon } from 'lucide-react';
import type { TFunction } from 'i18next';
import {
  TELEMETRY_DAILY_LIMIT,
  TELEMETRY_KINDS,
  TELEMETRY_METRICS,
  isTelemetryMetric,
  type TelemetryKind,
} from '@atd/agent-contracts';
import { CHANNEL_ICONS, metricBuckets, metricNote, metricTitle } from './telemetry-sample-copy';

const categories = [
  { id: 'envelope', icon: FileKey2 },
  { id: 'measurement', icon: ChartColumn },
  { id: 'other', icon: Braces },
] as const;
type FieldCategory = (typeof categories)[number]['id'];
export type Category = FieldCategory | TelemetryKind;

export interface CatalogGroup {
  id: Category;
  icon: LucideIcon;
  title: string;
  description: string;
  entries: { name: string; label: string; description: string }[];
}

const fields = {
  schemaVersion: 'envelope',
  kind: 'envelope',
  reportId: 'envelope',
  metric: 'measurement',
  counts: 'measurement',
} as const satisfies Record<string, FieldCategory>;

function knownField(name: string): name is keyof typeof fields {
  return Object.hasOwn(fields, name);
}

function matches(query: string, ...values: string[]) {
  return values.some((value) => value.toLowerCase().includes(query));
}

/** The service decides which fields are permitted. Keep unfamiliar names visible as returned. */
export function fieldGroups(
  allowedFields: readonly string[],
  query: string,
  t: TFunction<'settings'>,
): CatalogGroup[] {
  const entries = allowedFields.map((name) => {
    const key = knownField(name) ? name : 'unknown';
    return {
      name,
      category: key === 'unknown' ? 'other' : fields[key],
      label: t(`telemetry.preview.fieldLabels.${key}`),
      description: t(`telemetry.preview.fieldDescriptions.${key}`, {
        limit: TELEMETRY_DAILY_LIMIT,
      }),
    };
  });
  return categories
    .map(({ id, icon }) => {
      const title = t(`telemetry.preview.categories.${id}.title`);
      const description = t(`telemetry.preview.categories.${id}.description`);
      const group = entries.filter(
        (entry) =>
          entry.category === id &&
          matches(query, title, description, entry.name, entry.label, entry.description),
      );
      return { id, icon, title, description, entries: group };
    })
    .filter((group) => group.entries.length > 0);
}

/** Available before opting in. Use the wire catalog, including categories with no pending samples. */
export function metricGroups(query: string, t: TFunction<'settings'>): CatalogGroup[] {
  const metrics = Object.keys(TELEMETRY_METRICS).filter(isTelemetryMetric);
  return TELEMETRY_KINDS.map((id) => {
    const title = t(`telemetry.${id}.title`);
    const description = t(`telemetry.${id}.description`);
    const entries = metrics
      .filter((metric) => TELEMETRY_METRICS[metric].kind === id)
      .map((name) => ({
        name,
        label: metricTitle(name, t),
        description: [
          metricNote(name, t),
          metricBuckets(name, t)
            .map(({ label }) => label)
            .join(' · '),
        ]
          .filter(Boolean)
          .join(' '),
      }))
      .filter((entry) =>
        matches(
          query,
          title,
          entry.name,
          entry.label,
          entry.description,
          ...TELEMETRY_METRICS[entry.name].buckets,
        ),
      );
    return { id, icon: CHANNEL_ICONS[id], title, description, entries };
  }).filter((group) => group.entries.length > 0);
}
