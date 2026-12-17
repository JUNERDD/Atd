import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@atd/ui/components/select';
import { Item, ItemContent } from '@atd/ui/components/item';
import { Label } from '@atd/ui/components/label';
import { useId, type ReactNode } from 'react';

type Row = {
  anchor: string;
  note?: ReactNode;
  icon?: ReactNode;
  error?: string | undefined;
};

export function ChoiceRow({
  id,
  label,
  row,
  children,
}: {
  id?: string;
  label: string;
  row: Row;
  children: ReactNode;
}) {
  return (
    <Item size="sm" asChild className="settings-card-row voice-choice">
      <li data-settings-anchor={row.anchor}>
        <div className="flex min-w-0 flex-1 items-center gap-3">
          {row.icon}
          <ItemContent>
            {id ? (
              <Label htmlFor={id} className="leading-snug">
                {label}
              </Label>
            ) : (
              <span className="leading-snug font-medium">{label}</span>
            )}
            {row.note && (
              <div id={id && id + '-note'} className="voice-note">
                {row.note}
              </div>
            )}
            {row.error && (
              <p id={id && id + '-error'} role="alert" className="settings-inline-error">
                {row.error}
              </p>
            )}
          </ItemContent>
        </div>
        {children}
      </li>
    </Item>
  );
}

export function Choice<T extends string>({
  label,
  value,
  items,
  onChange,
  disabled = false,
  placeholder,
  row,
}: {
  label: string;
  value: string;
  items: readonly { id: T; label: string; disabled?: boolean; shortLabel?: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
  placeholder?: string;
  row?: Row;
}) {
  const id = useId();
  const selected = items.find((item) => item.id === value);
  const picker = (
    <Select
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        const option = items.find((item) => item.id === next);
        if (option) onChange(option.id);
      }}
    >
      <SelectTrigger
        id={id}
        size={row ? 'sm' : 'default'}
        className={row ? 'voice-picker' : 'w-full min-w-0'}
        aria-invalid={Boolean(row?.error)}
        aria-describedby={
          [row?.note && id + '-note', row?.error && id + '-error'].filter(Boolean).join(' ') ||
          undefined
        }
        title={selected?.label}
      >
        <SelectValue placeholder={placeholder}>
          {selected && <span className="truncate">{selected.shortLabel ?? selected.label}</span>}
        </SelectValue>
      </SelectTrigger>
      <SelectContent align={row ? 'end' : 'start'}>
        {items.map((option) => (
          <SelectItem key={option.id} value={option.id} disabled={option.disabled ?? false}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
  if (row)
    return (
      <ChoiceRow id={id} label={label} row={row}>
        {picker}
      </ChoiceRow>
    );
  return (
    <div className="settings-field min-w-0">
      <Label htmlFor={id}>{label}</Label>
      {picker}
    </div>
  );
}
