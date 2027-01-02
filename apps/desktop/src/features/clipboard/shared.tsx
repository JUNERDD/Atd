import { useTranslation } from 'react-i18next';
import { useEffect, useRef } from 'react';
import { Button } from '@atd/ui/components/button';
import { Input } from '@atd/ui/components/input';
import { useCompositionInput } from '@atd/ui/lib/ime';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@atd/ui/components/dropdown-menu';
import { Check, ChevronDown, Search, Sparkle, X } from 'lucide-react';
import { IconButton } from '../../components/icon-button';
import { useSearchMotion } from './use-search-motion';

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

function SearchIcon({ pending }: { pending: boolean }) {
  const { icon, turning } = useSearchMotion(pending);
  return (
    <span
      ref={icon}
      aria-hidden="true"
      className="search-icon pointer-events-none grid size-7 shrink-0 place-items-center"
      data-turning={turning}
    >
      <Search className="search-lens" size={19} strokeWidth={1.85}>
        <path className="lens-reflection" d="M6.6 10A4.5 4.5 0 0 1 10 6.6" strokeWidth={1.5} />
      </Search>
      <Sparkle className="lens-glint" size={4.5} fill="currentColor" strokeWidth={0} />
      <Sparkle className="lens-glint" size={3.5} fill="currentColor" strokeWidth={1} />
    </span>
  );
}

export function SearchBox({
  query,
  change,
  placeholder,
  pending,
}: {
  query: string;
  change: (next: string) => void;
  placeholder: string;
  pending: boolean;
}) {
  const { t } = useTranslation('clipboard');
  const field = useRef<HTMLInputElement>(null);
  const input = useCompositionInput(query, change);
  useEffect(() => {
    field.current?.focus();
  }, []);
  return (
    <div className="searchbox">
      <SearchIcon pending={pending} />
      <Input
        ref={field}
        type="text"
        maxLength={1024}
        data-search="clips"
        aria-label={placeholder}
        placeholder={placeholder}
        autoComplete="off"
        {...input}
      />
      {input.value && (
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
