import { ArrowUp, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { motion } from 'motion/react';
import { Button } from '@atd/ui/components/button';
import { pluginQuickCommands, QUICK_COMMANDS } from '../../../quick-panel/quick-commands';
import { PreviewClip } from './preview-clip';
import { PreviewGlass, PreviewItems, PreviewPanel, type PreviewItem } from './preview-parts';
import { ITEM_MOTION } from './preview-motion';
import '../../../../components/composer.css';

/**
 * Quick commands where they show: the `/` list open over the composer at the bottom of the panel,
 * with a leading `/` typed. Each row is drawn as the list draws it (`QuickRow`): icon, title, the
 * one-line description and its `/name`. The list shows its first rows (`PreviewClip`) and slides
 * to the lit one.
 */
export function SlashPreview({ items }: { items: readonly PreviewItem[] }) {
  const { t } = useTranslation('panel');
  // Plugin rows show the `/name` the editor recognizes, shared names qualified by their plugin.
  const names = new Map(
    pluginQuickCommands(items.map((item) => item.entry)).map(({ id, entry }) => [entry.id, id]),
  );

  return (
    <PreviewPanel crop="bottom">
      <div className="layout-preview-quick glass-host">
        <PreviewGlass />
        <PreviewClip>
          <div className="layout-preview-heading">{t('quickPanel.groups.commands')}</div>
          <PreviewItems>
            {items.map((item) => {
              const { entry } = item;
              const name = entry.kind === 'command' ? names.get(entry.id) : entry.name;
              const command =
                entry.kind === 'builtin'
                  ? QUICK_COMMANDS.find(({ id }) => id === entry.name)
                  : null;
              const description = command
                ? t(`quickPanel.commands.${command.id}.description`)
                : entry.kind === 'command'
                  ? entry.description
                  : '';
              return (
                <motion.div
                  key={item.id}
                  {...ITEM_MOTION}
                  className="layout-preview-option"
                  data-active={item.active || undefined}
                >
                  {item.icon}
                  <span className="layout-preview-option-text">
                    <span className="truncate">{item.title}</span>
                    {description && (
                      <span className="truncate text-xs text-muted-foreground">{description}</span>
                    )}
                  </span>
                  {name && <span className="layout-preview-option-status">/{name}</span>}
                </motion.div>
              );
            })}
          </PreviewItems>
        </PreviewClip>
      </div>
      <div className="composer-surface glass-control surface-glass">
        <Button type="button" variant="glass-ghost" size="icon-sm" className="composer-attach">
          <Plus />
        </Button>
        <span className="layout-preview-draft">
          /<span className="layout-preview-caret" />
        </span>
        <div className="composer-actions">
          <Button type="button" variant="default" size="icon-sm" className="composer-send">
            <ArrowUp />
          </Button>
        </div>
      </div>
    </PreviewPanel>
  );
}
