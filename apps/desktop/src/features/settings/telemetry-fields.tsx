import { useTranslation } from 'react-i18next';
import { Card } from '@atd/ui/components/card';
import { Item, ItemContent, ItemGroup, ItemTitle, ItemDescription } from '@atd/ui/components/item';
import { TelemetryRow } from './telemetry-row';

import type { Category, CatalogGroup } from './telemetry-field-catalog';
export type CatalogSection = 'fields' | 'metrics';

export function FieldList({ group }: { group: CatalogGroup }) {
  return (
    <Card size="sm" className="settings-card select-text">
      <ItemGroup>
        {group.entries.map(({ name, label, description }) => (
          <Item key={name} asChild size="sm" className="settings-card-row telemetry-field">
            <li>
              <ItemContent>
                <ItemTitle className="whitespace-normal">{label}</ItemTitle>
                <ItemDescription className="whitespace-normal">{description}</ItemDescription>
              </ItemContent>
              <code>{name}</code>
            </li>
          </Item>
        ))}
      </ItemGroup>
    </Card>
  );
}

export function TelemetryFields({
  section,
  groups,
  searching,
  onOpen,
}: {
  section: CatalogSection;
  groups: CatalogGroup[];
  searching: boolean;
  onOpen: (category: Category) => void;
}) {
  const { t } = useTranslation('settings');
  if (!groups.length) return null;
  const headingId = `telemetry-${section}`;
  return (
    <section className="settings-shortcut-group" aria-labelledby={headingId}>
      <h3 id={headingId} className="settings-section-title">
        {t(`telemetry.preview.categories.${section}`)}
      </h3>
      <Card size="sm" className="settings-card">
        <ItemGroup>
          {groups.map(({ id, icon: Icon, title, description, entries }) => (
            <TelemetryRow
              key={id}
              icon={<Icon aria-hidden="true" />}
              title={title}
              description={
                searching
                  ? entries
                      .slice(0, 2)
                      .map((item) => item.label)
                      .join(' · ')
                  : description
              }
              value={t(`telemetry.preview.counts.${section}`, { count: entries.length })}
              onOpen={() => onOpen(id)}
            />
          ))}
        </ItemGroup>
      </Card>
      {section === 'fields' && !searching && (
        <p className="px-1 text-xs/relaxed text-muted-foreground">
          {t('telemetry.preview.excluded')}
        </p>
      )}
    </section>
  );
}
