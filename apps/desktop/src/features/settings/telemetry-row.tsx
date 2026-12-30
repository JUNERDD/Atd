import { useId, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@atd/ui/components/item';

type RowProps = {
  icon: ReactNode;
  title: string;
  description: string;
  value?: ReactNode;
  onOpen: () => void;
};

export function TelemetryRow({ icon, title, description, value, onOpen }: RowProps) {
  const id = useId();
  return (
    <Item asChild size="sm" className="settings-card-row open-row flex-nowrap gap-x-2.5">
      <li>
        <button
          type="button"
          className="open-row-button"
          aria-labelledby={id}
          aria-describedby={value ? `${id}-description ${id}-value` : `${id}-description`}
          onClick={onOpen}
        />
        <ItemMedia variant="icon">{icon}</ItemMedia>
        <ItemContent>
          <ItemTitle id={id} className="whitespace-normal">
            {title}
          </ItemTitle>
          <ItemDescription id={`${id}-description`} className="whitespace-normal">
            {description}
          </ItemDescription>
        </ItemContent>
        {value && (
          <span
            id={`${id}-value`}
            className="max-w-2/5 min-w-0 shrink-0 text-end text-xs wrap-anywhere text-muted-foreground tabular-nums"
          >
            {value}
          </span>
        )}
        <ChevronRight className="settings-panel-chevron" aria-hidden="true" />
      </li>
    </Item>
  );
}
