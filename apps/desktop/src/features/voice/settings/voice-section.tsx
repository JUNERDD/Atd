import type { ReactNode } from 'react';
import { Card } from '@atd/ui/components/card';
import { ItemGroup } from '@atd/ui/components/item';

export function VoiceSection({
  id,
  title,
  action,
  children,
}: {
  id: string;
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-2">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={id} className="settings-section-title">
          {title}
        </h3>
        {action}
      </header>
      {children}
    </section>
  );
}

export function VoiceList({ children }: { children: ReactNode }) {
  return (
    <Card size="sm" className="settings-card">
      <ItemGroup>{children}</ItemGroup>
    </Card>
  );
}
