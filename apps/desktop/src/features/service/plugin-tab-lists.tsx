import { useId, useState } from 'react';
import { CircleAlert, RotateCcw, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Switch } from '@atd/ui/components/switch';
import { Tooltip, TooltipContent, TooltipTrigger } from '@atd/ui/components/tooltip';
import { ItemContextMenu, ItemMenuItem, ItemMenuSeparator } from '../../components/item-menu';
import '../../components/open-row.css';
import type { ExtensionCommandRow } from './extension-commands';
import { ExtensionRemoveDialog } from './extension-remove-dialog';
import { ExtensionMenu } from './extension-row';
import { RestoreBuiltinDialog, SkillBuiltinStatus } from './extension-skill-builtin';
import './plugin-page-flow.css';
import type { CommandMatch, SkillMatch } from './use-extension-matches';

/** Flush-right Rhea switch for Scheme A plugin tab rows, with plugin-off tooltip support. */
export function TabRowSwitch({
  name,
  enabled,
  disabled,
  pending = false,
  lockedReason = null,
  onEnabledChange,
}: {
  name: string;
  enabled: boolean;
  disabled: boolean;
  pending?: boolean;
  lockedReason?: string | null;
  onEnabledChange: (enabled: boolean) => void;
}) {
  const { t } = useTranslation('settings');
  const reasonId = useId();
  const locked = Boolean(lockedReason);
  const toggle = (
    <Switch
      aria-label={t('extensions.enableFor', { name })}
      aria-describedby={locked ? reasonId : undefined}
      aria-disabled={locked || pending || undefined}
      aria-busy={pending || undefined}
      className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
      checked={enabled}
      disabled={disabled}
      onCheckedChange={(checked) => {
        if (!locked && !pending) onEnabledChange(checked);
      }}
    />
  );
  if (!locked) return toggle;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex">
          {toggle}
          <span id={reasonId} className="sr-only">
            {lockedReason}
          </span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="left" sideOffset={4}>
        {lockedReason}
      </TooltipContent>
    </Tooltip>
  );
}

/** Scheme A hairline `.plugin-flow-group` list for a plugin page's Skills tab. */
export function PluginTabSkillsList({
  title,
  items,
  connected,
  busyId,
  duplicating,
  lockedReason,
  onOpen,
  onEnabled,
  onDuplicate,
  onRestore,
  onDelete,
}: {
  title: string;
  items: readonly SkillMatch[];
  connected: boolean;
  busyId: string | null;
  duplicating: boolean;
  lockedReason: string | null;
  onOpen: (name: string) => void;
  onEnabled: (name: string, enabled: boolean) => void;
  onDuplicate?: ((kind: 'skill', name: string) => void) | undefined;
  onRestore: (id: string) => Promise<{ backupPath: string | null } | undefined>;
  onDelete: (name: string) => void;
}) {
  const { t } = useTranslation('settings');
  const [restoring, setRestoring] = useState<{ id: string; name: string } | null>(null);
  const [outcome, setOutcome] = useState<
    { kind: 'backup'; name: string; path: string } | { kind: 'failed'; name: string } | null
  >(null);
  const [deleting, setDeleting] = useState<string | null>(null);

  function restore(target: { id: string; name: string }) {
    setOutcome(null);
    void onRestore(target.id).then((result) => {
      if (!result) setOutcome({ kind: 'failed', name: target.name });
      else if (result.backupPath !== null)
        setOutcome({ kind: 'backup', name: target.name, path: result.backupPath });
    });
  }

  return (
    <section aria-label={title} className="flex flex-col gap-2">
      {outcome?.kind === 'backup' ? (
        <output className="settings-status">
          {t('extensions.restoreBackupPath', { name: outcome.name, path: outcome.path })}
        </output>
      ) : outcome?.kind === 'failed' ? (
        <p className="settings-inline-error" role="alert">
          <CircleAlert aria-hidden />
          <span>{t('extensions.restoreFailed', { name: outcome.name })}</span>
        </p>
      ) : null}
      <ul className="plugin-flow-group list-none">
        {items.map(({ row, description }) => {
          const builtin = row.builtin;
          const showRestore = builtin !== null && builtin.status !== 'current';
          const rowBusy = busyId === (builtin ? builtin.id : row.name);
          const menu =
            showRestore || !row.readOnly ? (
              <>
                {builtin && showRestore ? (
                  <ItemMenuItem
                    disabled={!connected || rowBusy}
                    onSelect={() => setRestoring({ id: builtin.id, name: row.name })}
                  >
                    <RotateCcw />
                    {t('extensions.restoreAction')}
                  </ItemMenuItem>
                ) : null}
                {row.readOnly ? null : (
                  <>
                    {showRestore ? <ItemMenuSeparator /> : null}
                    <ItemMenuItem
                      variant="destructive"
                      disabled={!connected || rowBusy}
                      onSelect={() => setDeleting(row.name)}
                    >
                      <Trash2 />
                      {t('extensions.delete')}
                    </ItemMenuItem>
                  </>
                )}
              </>
            ) : null;
          return (
            <ItemContextMenu
              key={row.name}
              menu={menu ? <ExtensionMenu onDetails={() => onOpen(row.name)} menu={menu} /> : null}
            >
              <li className="plugin-flow-row open-row">
                <button
                  type="button"
                  className="open-row-button"
                  aria-label={t('extensions.viewDetailsFor', { name: row.name })}
                  onClick={() => onOpen(row.name)}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-sm font-medium text-foreground" title={row.name}>
                      {row.name}
                    </span>
                    {builtin ? <SkillBuiltinStatus status={builtin.status} /> : null}
                  </div>
                  {description ? (
                    <p
                      className="mt-0.5 truncate text-xs text-muted-foreground"
                      title={description}
                    >
                      {description}
                    </p>
                  ) : null}
                </div>
                <div data-slot="item-actions" className="flex shrink-0 items-center gap-3">
                  {row.readOnly && onDuplicate ? (
                    <button
                      type="button"
                      className="plugin-inline-link shrink-0 text-xs"
                      disabled={!connected || rowBusy || duplicating}
                      onClick={() => onDuplicate('skill', row.name)}
                    >
                      {t('extensions.plugins.item.duplicate')}
                    </button>
                  ) : builtin && showRestore ? (
                    <button
                      type="button"
                      className="plugin-inline-link shrink-0 text-xs"
                      disabled={!connected || rowBusy}
                      onClick={() => setRestoring({ id: builtin.id, name: row.name })}
                    >
                      {t('extensions.restoreAction')}
                    </button>
                  ) : null}
                  <TabRowSwitch
                    name={row.name}
                    enabled={row.enabled}
                    disabled={!connected}
                    pending={rowBusy}
                    lockedReason={lockedReason}
                    onEnabledChange={(enabled) => onEnabled(row.name, enabled)}
                  />
                </div>
              </li>
            </ItemContextMenu>
          );
        })}
      </ul>
      <RestoreBuiltinDialog
        name={restoring?.name ?? null}
        onCancel={() => setRestoring(null)}
        onConfirm={() => {
          if (restoring) restore(restoring);
        }}
      />
      <ExtensionRemoveDialog
        name={deleting}
        title={t('extensions.deleteTitle', { name: deleting ?? '' })}
        description={t('extensions.deleteSkillDescription')}
        confirm={t('extensions.delete')}
        onCancel={() => setDeleting(null)}
        onConfirm={onDelete}
      />
    </section>
  );
}

/** Scheme A hairline `.plugin-flow-group` list for a plugin page's Commands tab. */
export function PluginTabCommandsList({
  title,
  items,
  connected,
  lockedReason,
  onOpen,
  onEnabled,
}: {
  title: string;
  items: readonly CommandMatch[];
  connected: boolean;
  lockedReason: string | null;
  onOpen: (row: ExtensionCommandRow) => void;
  onEnabled: (row: ExtensionCommandRow, enabled: boolean) => void;
}) {
  const { t } = useTranslation('settings');
  return (
    <section aria-label={title}>
      <ul className="plugin-flow-group list-none">
        {items.map(({ row, description }) => {
          const displayName = row.name.startsWith('/') ? row.name : `/${row.name}`;
          return (
            <li key={row.itemName} className="plugin-flow-row open-row">
              <button
                type="button"
                className="open-row-button"
                aria-label={t('extensions.plugins.page.openInCommandsFor', { name: displayName })}
                onClick={() => onOpen(row)}
              />
              <div className="min-w-0 flex-1">
                <div
                  className="truncate font-mono text-sm font-medium text-foreground"
                  title={displayName}
                >
                  {displayName}
                </div>
                {description ? (
                  <p className="mt-0.5 truncate text-xs text-muted-foreground" title={description}>
                    {description}
                  </p>
                ) : null}
              </div>
              <div data-slot="item-actions" className="flex shrink-0 items-center gap-3">
                <TabRowSwitch
                  name={displayName}
                  enabled={row.enabled}
                  disabled={!connected}
                  lockedReason={lockedReason}
                  onEnabledChange={(enabled) => onEnabled(row, enabled)}
                />
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
