import { CircleAlert } from 'lucide-react';
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemTitle,
} from '@atd/ui/components/item';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@atd/ui/components/select';
/** One option of a choice row: the saved value and the label its menu shows. */
interface Choice<T extends string> {
  value: T;
  label: string;
}

/**
 * A settings row that picks one value from a menu, with the chosen behavior described under the
 * title. Like the activation select, it is disabled while settings are unavailable, marked busy
 * while a save runs, and shows that save's failure below; the select wraps below the text at
 * narrow widths.
 */
export function SettingsChoiceRow<T extends string>({
  anchor,
  title,
  description,
  label,
  value,
  choices,
  disabled,
  pending,
  error,
  onChange,
}: {
  anchor?: string | undefined;
  title: string;
  description?: string | undefined;
  /** The select's accessible name. */
  label: string;
  value: T;
  choices: readonly Choice<T>[];
  disabled: boolean;
  pending: boolean;
  error?: string | undefined;
  onChange: (value: T) => void;
}) {
  return (
    <Item asChild size="sm" className="settings-card-row">
      <li data-settings-anchor={anchor}>
        {/* Wide enough that the select wraps below a long description in a narrow column. */}
        <ItemContent className={description ? 'min-w-[min(200px,100%)]' : 'min-w-0'}>
          <ItemTitle className="whitespace-normal">{title}</ItemTitle>
          {description && (
            <ItemDescription className="whitespace-normal">{description}</ItemDescription>
          )}
        </ItemContent>
        <ItemActions className="ml-auto flex-wrap justify-end">
          <Select
            value={value}
            disabled={disabled}
            onValueChange={(next) => {
              const choice = choices.find((item) => item.value === next);
              if (!pending && choice) onChange(choice.value);
            }}
          >
            <SelectTrigger size="sm" aria-label={label} aria-busy={pending || undefined}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {choices.map((choice) => (
                <SelectItem key={choice.value} value={choice.value}>
                  {choice.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </ItemActions>
        {error && (
          <ItemFooter role="alert" className="settings-inline-error items-start justify-start">
            <CircleAlert aria-hidden="true" />
            <span>{error}</span>
          </ItemFooter>
        )}
      </li>
    </Item>
  );
}
