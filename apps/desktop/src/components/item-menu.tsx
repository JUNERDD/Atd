import {
  createContext,
  use,
  useState,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@atd/ui/components/context-menu';
import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from '@atd/ui/components/dropdown-menu';

/**
 * The actions of a list item, written once and shown both by its More button and by a right-click
 * (or Control-click) on the item. Radix scopes each menu's items to that menu, so an item renders
 * as the item of whichever menu holds it: the More dropdown by default, the context menu inside
 * `ItemContextMenu`. Every item with a More menu takes the same actions on right-click.
 */

type MenuKind = 'dropdown' | 'context';
const MenuKindContext = createContext<MenuKind>('dropdown');

/** A menu item for both menus; same props as `DropdownMenuItem`. */
export function ItemMenuItem(
  props: ComponentProps<typeof DropdownMenuItem> & ComponentProps<typeof ContextMenuItem>,
) {
  return use(MenuKindContext) === 'context' ? (
    <ContextMenuItem {...props} />
  ) : (
    <DropdownMenuItem {...props} />
  );
}

export function ItemMenuSeparator() {
  return use(MenuKindContext) === 'context' ? <ContextMenuSeparator /> : <DropdownMenuSeparator />;
}

export function ItemMenuGroup({ children }: { children: ReactNode }) {
  return use(MenuKindContext) === 'context' ? (
    <ContextMenuGroup>{children}</ContextMenuGroup>
  ) : (
    <DropdownMenuGroup>{children}</DropdownMenuGroup>
  );
}

export function ItemMenuLabel({ children }: { children: ReactNode }) {
  return use(MenuKindContext) === 'context' ? (
    <ContextMenuLabel>{children}</ContextMenuLabel>
  ) : (
    <DropdownMenuLabel>{children}</DropdownMenuLabel>
  );
}

export type ItemMenuContent = ReactNode | (() => ReactNode);

/**
 * Opens `menu`, the item's More actions, where the user right-clicks `children`, the item's root
 * element (it takes the trigger's props and ref, and while the menu is open `data-state="open"`,
 * which keeps the row lit like an open More menu does). Without a menu the item keeps the
 * system's own context menu. Defers mounting `ContextMenuContent` (and calling a lazy `menu`
 * factory) until the user opens the menu, using controlled `open` state so the first open commits
 * in the same frame as Radix's pointer anchor update.
 */
export function ItemContextMenu({
  menu,
  children,
}: {
  menu: ItemMenuContent;
  children: ReactElement;
}) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const hasMenu = Boolean(menu);

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (next) setMounted(true);
  }

  return (
    <ContextMenu open={hasMenu && open} onOpenChange={handleOpenChange}>
      <ContextMenuTrigger asChild disabled={!hasMenu}>
        {children}
      </ContextMenuTrigger>
      {mounted && hasMenu ? (
        <ContextMenuContent>
          <MenuKindContext value="context">
            {typeof menu === 'function' ? menu() : menu}
          </MenuKindContext>
        </ContextMenuContent>
      ) : null}
    </ContextMenu>
  );
}
