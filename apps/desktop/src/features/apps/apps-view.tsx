import { useState } from 'react';
import {
  AppWindow,
  Ellipsis,
  History,
  Pencil,
  Pin,
  PinOff,
  Sparkles,
  SquarePen,
  Trash2,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AppSummary } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@atd/ui/components/dropdown-menu';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@atd/ui/components/empty';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { IconButton } from '../../components/icon-button';
import { ItemMenuItem, ItemMenuSeparator } from '../../components/item-menu';
import { rowDate } from '../agent/history-view';
import { ListCardGrid, ListCardGridPlaceholder } from '../../components/list-card';
import { LoadingPlaceholder } from '../../components/loading-placeholder';
import { AppConfirmDialog, RenameAppDialog } from './app-dialogs';
import { AppListCard } from './app-list-card';
import { useAppActions } from './use-app-actions';
import { useAppConfirmations } from './use-app-confirmations';
import { useAppPins } from './use-app-pins';
import { useApps } from './use-apps';

/**
 * The panel's My apps view: every app the agent built, most recently updated first, as cards like
 * Settings' (`ListCardGrid`). A click on a card opens the app, and dragging the card out of the
 * panel pins it to the desktop; its actions are the pin toggle (Pin to Desktop or Remove from
 * Desktop), Continue editing (the conversation that builds the app) and More (Figma
 * `App / App actions menu`: Rename, Versions in Settings, Delete), which a right-click on the card
 * opens too. Above the cards, as above task history's, a bar counts the apps and leads to Create
 * app, the view's primary action like a Settings list's New, which starts the seeded conversation
 * that builds one; it stays there while the list loads, is empty or failed, since creating needs
 * none of it.
 */
export function AppsView({
  onCreate,
  onOpenTask,
}: {
  onCreate: () => void;
  onOpenTask: (taskId: string) => void;
}) {
  const { t, i18n } = useTranslation('apps');
  const { apps, error, retry } = useApps();
  const actions = useAppActions();
  const confirmations = useAppConfirmations(actions);
  const pins = useAppPins();
  const [renaming, setRenaming] = useState<AppSummary | null>(null);
  // Cards are dated against when the view opened, so they hold still while it is browsed.
  const [now] = useState(() => new Date());
  return (
    <section className="panel-content task-history" aria-label={t('panel.label')}>
      <div className="flex items-center gap-2 pb-3">
        <p className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
          {apps?.length ? t('panel.count', { count: apps.length }) : null}
        </p>
        <Button onClick={onCreate}>
          <Sparkles data-icon="inline-start" />
          {t('panel.create')}
        </Button>
      </div>
      <ScrollArea className="apps-view-scroll min-h-0 flex-1" gutter="none" scrollShadow>
        <div className="apps-view-body">
          {apps?.length ? (
            <ListCardGrid className="apps-view-grid">
              {apps.map((app) => {
                const busy = actions.busy.has(app.id);
                const pinned = pins.pinned.has(app.id);
                const date = rowDate(new Date(app.updatedAt), now, i18n.language, false);
                const menu = (
                  <>
                    <ItemMenuItem onSelect={() => setRenaming(app)}>
                      <Pencil />
                      {t('panel.rename')}
                    </ItemMenuItem>
                    <ItemMenuItem onSelect={() => void actions.showInSettings(app.id)}>
                      <History />
                      {t('panel.versions')}
                    </ItemMenuItem>
                    <ItemMenuSeparator />
                    <ItemMenuItem
                      variant="destructive"
                      disabled={busy}
                      onSelect={() => confirmations.confirmDelete(app)}
                    >
                      <Trash2 />
                      {t('panel.delete')}
                    </ItemMenuItem>
                  </>
                );
                return (
                  <AppListCard
                    key={app.id}
                    app={app}
                    actions={actions}
                    meta={t('panel.rowMeta', { date, version: app.currentVersion })}
                    onDragOut={() => pins.dragOut(app)}
                    menu={menu}
                  >
                    <IconButton
                      label={pinned ? t('pin.remove') : t('pin.addHint')}
                      aria-label={
                        pinned
                          ? t('pin.removeLabel', { name: app.name })
                          : t('pin.addLabel', { name: app.name })
                      }
                      aria-disabled={pins.pending.has(app.id) || undefined}
                      onClick={() => void pins.toggle(app)}
                    >
                      {pinned ? <PinOff /> : <Pin />}
                    </IconButton>
                    <IconButton
                      label={t('panel.edit')}
                      aria-label={t('panel.editLabel', { name: app.name })}
                      aria-disabled={busy || undefined}
                      onClick={() => {
                        if (busy) return;
                        void actions.edit(app.id).then((taskId) => {
                          if (taskId) onOpenTask(taskId);
                        });
                      }}
                    >
                      <SquarePen />
                    </IconButton>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <IconButton
                          label={t('panel.more')}
                          aria-label={t('panel.moreLabel', { name: app.name })}
                          tooltip={false}
                        >
                          <Ellipsis />
                        </IconButton>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">{menu}</DropdownMenuContent>
                    </DropdownMenu>
                  </AppListCard>
                );
              })}
            </ListCardGrid>
          ) : !apps && !error ? (
            <LoadingPlaceholder label={t('panel.loading')}>
              <ListCardGridPlaceholder className="apps-view-grid" actions="icons-3" />
            </LoadingPlaceholder>
          ) : (
            <Empty className="px-4 py-10">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <AppWindow />
                </EmptyMedia>
                <EmptyTitle className="text-base">
                  {error ? t('panel.loadError') : t('panel.empty')}
                </EmptyTitle>
                <EmptyDescription>{error ?? t('panel.emptyDescription')}</EmptyDescription>
              </EmptyHeader>
              {error && (
                <EmptyContent>
                  <Button variant="outline" onClick={retry}>
                    {t('panel.retry')}
                  </Button>
                </EmptyContent>
              )}
            </Empty>
          )}
        </div>
      </ScrollArea>
      <RenameAppDialog app={renaming} onClose={() => setRenaming(null)} onSave={actions.rename} />
      <AppConfirmDialog confirmation={confirmations.confirmation} onClose={confirmations.close} />
    </section>
  );
}
