import { useId } from 'react';
import { ChevronRight } from 'lucide-react';
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from '@atd/ui/components/item';
import '../../../components/open-row.css';

/**
 * A settings row that opens another page, as the color theme's row does: a button fills the row
 * (`open-row`), named by the title and described by the line under it, with a chevron at the end.
 */
export function LayoutLinkRow({
  title,
  description,
  anchor,
  onOpen,
}: {
  title: string;
  description: string;
  /** The `data-settings-anchor` that settings search reveals. */
  anchor?: string;
  onOpen: () => void;
}) {
  const ids = useId();
  return (
    <Item asChild size="sm" className="settings-card-row settings-panel-summary open-row">
      <li data-settings-anchor={anchor}>
        <button
          type="button"
          className="open-row-button"
          aria-labelledby={`${ids}-title`}
          aria-describedby={`${ids}-description`}
          onClick={onOpen}
        />
        <ItemContent>
          <ItemTitle id={`${ids}-title`} className="whitespace-normal">
            {title}
          </ItemTitle>
          <ItemDescription id={`${ids}-description`} className="whitespace-normal">
            {description}
          </ItemDescription>
        </ItemContent>
        <ItemActions className="ml-auto">
          <ChevronRight className="settings-panel-chevron" aria-hidden="true" />
        </ItemActions>
      </li>
    </Item>
  );
}
