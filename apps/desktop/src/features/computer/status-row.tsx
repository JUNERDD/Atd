import type { ReactNode } from 'react';
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemMedia,
  ItemTitle,
} from '@atd/ui/components/item';

/**
 * One row of a status card (this one and Atd for Chrome's): an icon, a title and a wrapping
 * description, and at the trailing edge an optional action or a secondary value such as an
 * engine's version. The text keeps at least 200px, as in the other settings cards, so a trailing
 * part that does not fit beside it moves below instead of squeezing it. `note` adds a line of what
 * it can do; `detail` is the shell's own words for a failure: kept to two lines so a long path or
 * error cannot flood the card, with the whole text on hover.
 */
export function StatusRow({
  icon,
  title,
  description,
  note,
  detail,
  action,
  stackAction = false,
  anchor,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  note?: string | undefined;
  detail?: string | undefined;
  action?: ReactNode;
  stackAction?: boolean;
  anchor?: string;
}) {
  return (
    <Item asChild size="sm" className="settings-card-row">
      <li data-settings-anchor={anchor}>
        <ItemMedia variant="icon" aria-hidden="true">
          {icon}
        </ItemMedia>
        <ItemContent className={stackAction ? undefined : 'min-w-[min(200px,100%)]'}>
          <ItemTitle className="whitespace-normal">{title}</ItemTitle>
          <ItemDescription className="whitespace-normal">{description}</ItemDescription>
          {note ? (
            <ItemDescription className="text-xs whitespace-normal">{note}</ItemDescription>
          ) : null}
          {detail ? (
            <ItemDescription
              className="line-clamp-2 text-xs break-words whitespace-normal"
              title={detail}
            >
              {detail}
            </ItemDescription>
          ) : null}
        </ItemContent>
        {action &&
          (stackAction ? (
            <ItemFooter className="justify-end">{action}</ItemFooter>
          ) : (
            <ItemActions className="ml-auto">{action}</ItemActions>
          ))}
      </li>
    </Item>
  );
}
