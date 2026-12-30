import type { ReactNode } from 'react';
import { Card } from '@atd/ui/components/card';

export function TelemetryFacts({
  title,
  values,
}: {
  title: string;
  values: [label: string, value: ReactNode][];
}) {
  return (
    <section className="settings-shortcut-group">
      <h3 className="settings-section-title">{title}</h3>
      <Card size="sm" className="settings-card">
        <dl className="telemetry-facts px-3.5 text-sm wrap-anywhere select-text">
          {values.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </Card>
    </section>
  );
}
