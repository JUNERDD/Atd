import { useTranslation } from 'react-i18next';
import { useEffect, useRef } from 'react';
import { Button } from '@atd/ui/components/button';
import { Input } from '@atd/ui/components/input';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@atd/ui/components/dropdown-menu';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import { IconButton } from '../../components/icon-button';

export function Brand() {
  return <span aria-hidden="true" className="panel-brand bg-foreground" />;
}

export function Picker<T extends string>({
  name,
  value,
  choices,
  label,
  change,
}: {
  name?: string;
  value: T;
  choices: readonly T[];
  label: (choice: T) => string;
  change: (t: T) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="sm"
          variant="secondary"
          aria-label={name ? [name, label(value)].join(', ') : undefined}
        >
          {label(value)}
          <ChevronDown className="size-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {choices.map((c) => (
          <DropdownMenuItem key={c} onSelect={() => change(c)}>
            {label(c)}
            {c === value && <Check className="ml-auto" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
export function SearchBox({
  query,
  change,
  placeholder,
}: {
  query: string;
  change: (next: string) => void;
  placeholder: string;
}) {
  const { t } = useTranslation('clipboard');
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    field.current?.focus();
  }, []);
  return (
    <div className="searchbox">
      <span
        aria-hidden="true"
        className="search-icon pointer-events-none grid size-7 shrink-0 place-items-center"
      >
        <Search />
      </span>
      <Input
        ref={field}
        type="text"
        data-search="clips"
        aria-label={placeholder}
        placeholder={placeholder}
        autoComplete="off"
        value={query}
        onChange={(e) => change(e.target.value)}
      />
      {query && (
        <IconButton
          label={t('clearSearch')}
          size="icon-xs"
          onClick={() => {
            change('');
            field.current?.focus();
          }}
        >
          <X />
        </IconButton>
      )}
    </div>
  );
}
