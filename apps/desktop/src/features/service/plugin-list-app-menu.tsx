import type { ReactNode } from 'react';
import { AppWindow, Ellipsis, Info, Pencil, Trash2, Undo2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@atd/ui/components/dropdown-menu';
import { IconButton } from '../../components/icon-button';
import { ItemMenuItem, ItemMenuSeparator } from '../../components/item-menu';

/**
 * An app's More items (Figma `App / Plugin actions menu · Rhea`, Kind=App), which a right-click on
 * its card opens too: Open and View details, then Edit and Revert to previous version, then Delete
 * apart from them. Each runs the app's own action (`useAppActions`), so an app whose migration did
 * not finish offers them all, as the legacy app code still serves it. Revert needs a version
 * before the current one; the writes wait while one for the app runs (`locked`).
 */
export function PluginAppMenu({
  version,
  locked,
  onOpen,
  onDetails,
  onEdit,
  onRevert,
  onDelete,
}: {
  /** The app's current version. */
  version: number;
  locked: boolean;
  onOpen: () => void;
  onDetails: () => void;
  onEdit: () => void;
  onRevert: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation('apps');
  const { t: tSettings } = useTranslation('settings');
  return (
    <>
      <ItemMenuItem disabled={locked} onSelect={onOpen}>
        <AppWindow />
        {t('panel.open')}
      </ItemMenuItem>
      <ItemMenuItem onSelect={onDetails}>
        <Info />
        {tSettings('extensions.viewDetails')}
      </ItemMenuItem>
      <ItemMenuSeparator />
      <ItemMenuItem disabled={locked} onSelect={onEdit}>
        <Pencil />
        {t('extensions.edit')}
      </ItemMenuItem>
      {/* Versions count up one per publish and only the oldest are pruned, so the previous
          version is kept exactly when the current one is not the first. */}
      <ItemMenuItem disabled={locked || version < 2} onSelect={onRevert}>
        <Undo2 />
        {t('extensions.revert')}
      </ItemMenuItem>
      <ItemMenuSeparator />
      <ItemMenuItem variant="destructive" disabled={locked} onSelect={onDelete}>
        <Trash2 />
        {t('panel.delete')}
      </ItemMenuItem>
    </>
  );
}

/**
 * More on an app's card, in the column where a plugin card's More sits. Its items are the whole
 * app menu (`PluginAppMenu`), which leads with Open, so it does not prepend View details as a
 * plugin's More does.
 */
export function PluginAppMore({ name, menu }: { name: string; menu: ReactNode }) {
  const { t } = useTranslation('settings');
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          label={t('extensions.more')}
          aria-label={t('extensions.moreActionsFor', { name })}
          tooltip={false}
        >
          <Ellipsis />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">{menu}</DropdownMenuContent>
    </DropdownMenu>
  );
}
