import { Fragment, useRef, useState } from 'react';
import { useHotkeys } from 'react-hotkeys-hook';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ListFilter } from 'lucide-react';
import { Button } from '@atd/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@atd/ui/components/dropdown-menu';
import { Kbd, KbdGroup } from '@atd/ui/components/kbd';
import { isComposingKey } from '@atd/ui/lib/ime';
import { filters, type Filter } from './records';

const shortcuts = ['meta+shift+f', ...filters.map((_, index) => `meta+${index + 1}`)];

function focusSearch() {
  document
    .querySelector<HTMLInputElement>('input[data-search="clips"]')
    ?.focus({ preventScroll: true });
}

export function TypeFilter({ value, change }: { value: Filter; change: (next: Filter) => void }) {
  const { t } = useTranslation('clipboard');
  const [open, setOpen] = useState(false);
  const fromShortcut = useRef(false);
  const selected = useRef<HTMLDivElement>(null);

  useHotkeys(
    shortcuts,
    (_, hotkey) => {
      const key = hotkey.keys?.[0];
      if (key === 'f') {
        fromShortcut.current = !open;
        setOpen(!open);
        return;
      }
      const next = filters[Number(key) - 1];
      if (!next) return;
      if (next !== value) change(next);
      if (open) setOpen(false);
      else focusSearch();
    },
    {
      useKey: true,
      enableOnFormTags: ['input', 'menuitemradio'],
      preventDefault: true,
      ignoreEventWhen: (event) =>
        event.defaultPrevented ||
        event.repeat ||
        isComposingKey(event) ||
        !!document.querySelector('[role=dialog],[role=alertdialog]') ||
        (!open && !!document.querySelector('[role=menu]')),
    },
    [open, value, change],
  );

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" aria-keyshortcuts="Meta+Shift+F" className="type-filter-trigger">
          <ListFilter />
          {t(`type.${value}`)}
          <KbdGroup aria-hidden="true">
            <Kbd>⇧</Kbd>
            <Kbd>⌘</Kbd>
            <Kbd>F</Kbd>
          </KbdGroup>
          <ChevronDown className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        sideOffset={6}
        className="clip-type-menu"
        onFocus={(event) => {
          if (event.target !== event.currentTarget || !fromShortcut.current) return;
          fromShortcut.current = false;
          if (!selected.current) return;
          event.preventDefault();
          selected.current.focus({ preventScroll: true });
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          focusSearch();
        }}
      >
        <DropdownMenuRadioGroup value={value}>
          {filters.map((choice, index) => (
            <Fragment key={choice}>
              {choice === 'pinned' && <DropdownMenuSeparator className="mx-2 bg-border" />}
              <DropdownMenuRadioItem
                className="min-h-7.5 py-1 pr-3 pl-8"
                ref={choice === value ? selected : undefined}
                value={choice}
                aria-keyshortcuts={`Meta+${index + 1}`}
                textValue={t(`type.${choice}`)}
                onSelect={() => {
                  if (choice !== value) change(choice);
                }}
              >
                {t(`type.${choice}`)}
                <DropdownMenuShortcut
                  aria-hidden="true"
                  className="font-medium tracking-normal tabular-nums"
                >
                  ⌘{index + 1}
                </DropdownMenuShortcut>
              </DropdownMenuRadioItem>
              {choice === 'all' && <DropdownMenuSeparator className="mx-2 bg-border" />}
            </Fragment>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
