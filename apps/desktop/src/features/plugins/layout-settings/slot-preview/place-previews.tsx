import { useLayoutEffect, useRef, useState } from 'react';
import {
  Blocks,
  Copy,
  Ellipsis,
  GitFork,
  Minus,
  RefreshCw,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { motion } from 'motion/react';
import { Button } from '@atd/ui/components/button';
import { panelHeaderLayout } from '../../../agent/header-plugin-cap';
import { rendererPlatform } from '../../../../window-state';
import {
  PreviewItems,
  PreviewLine,
  PreviewMenu,
  PreviewMenuItem,
  PreviewPanel,
  PreviewSeparator,
  type PreviewItem,
} from './preview-parts';
import { ITEM_MOTION } from './preview-motion';

/** The turn's own actions before More (`TurnActions`), which Interface layout does not arrange. */
const TURN_BUTTONS = [
  ['copy', Copy],
  ['regenerate', RefreshCw],
  ['readAloud', Volume2],
  ['fork', GitFork],
] as const;

/**
 * Turn actions where they show: the end of an answer, its action bar, and the bar's More menu
 * open under More with the entries in order (`TurnActions`). With every entry hidden, the bar has
 * no More and nothing opens.
 */
export function TurnActionsPreview({ items }: { items: readonly PreviewItem[] }) {
  return (
    <PreviewPanel crop="middle">
      <div className="layout-preview-lines">
        <PreviewLine length="full" />
        <PreviewLine length="short" />
      </div>
      <div className="message-actions">
        {TURN_BUTTONS.map(([name, Icon]) => (
          <Button key={name} type="button" variant="ghost" size="icon-sm">
            <Icon />
          </Button>
        ))}
        {items.length > 0 && (
          <Button type="button" variant="ghost" size="icon-sm" aria-expanded="true">
            <Ellipsis />
          </Button>
        )}
      </div>
      {items.length > 0 && (
        <PreviewMenu align="start">
          <PreviewItems>
            {items.map((item) => (
              <PreviewMenuItem key={item.id} item={item} />
            ))}
          </PreviewItems>
        </PreviewMenu>
      )}
    </PreviewPanel>
  );
}

/**
 * The slice's width, at which the header folds its plugin entries as a panel that wide does: the
 * default panel's 420px on a roomy stage, narrower on a narrow one.
 */
function useSliceWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new ResizeObserver(() => setWidth(node.offsetWidth));
    observer.observe(node);
    setWidth(node.offsetWidth);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/**
 * The task panel header where it shows: the window's controls (inactive), the brand mark, the
 * title, and the header's buttons in order, the plugin entries the slice's width has no room for
 * collapsed into their shared menu button, which lights for any of them (`HeaderPluginEntries`).
 */
export function PanelHeaderPreview({ items }: { items: readonly PreviewItem[] }) {
  const { t } = useTranslation('panel');
  const [slice, width] = useSliceWidth();
  const platform = rendererPlatform();
  const { foldActions, inlinePluginCap } = panelHeaderLayout(width, platform);
  const folded = items.filter((item) => item.entry.kind === 'command').slice(inlinePluginCap);
  const buttons = foldActions
    ? [{ key: 'more', icon: <Ellipsis />, active: items.some(({ active }) => active) }]
    : items.flatMap((item) => {
        if (!folded.includes(item)) return [{ key: item.id, icon: item.icon, active: item.active }];
        if (item !== folded[0]) return [];
        return [{ key: 'folded', icon: <Blocks />, active: folded.some(({ active }) => active) }];
      });
  return (
    <PreviewPanel ref={slice} crop="top">
      <div className="layout-preview-header">
        {platform === 'darwin' && (
          <span className="layout-preview-window-controls" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
        )}
        <span className="layout-preview-brand">
          <span className="panel-brand bg-current" />
        </span>
        <span className="layout-preview-title">{t('header.newChat')}</span>
        <div className="header-controls">
          <PreviewItems>
            {buttons.map((button) => (
              <motion.span key={button.key} {...ITEM_MOTION} className="flex">
                <Button type="button" variant="ghost" size="icon-sm" aria-pressed={button.active}>
                  {button.icon}
                </Button>
              </motion.span>
            ))}
          </PreviewItems>
        </div>
        {platform === 'win32' && (
          <span className="layout-preview-caption-controls" aria-hidden="true">
            <Minus />
            <Square />
            <X />
          </span>
        )}
      </div>
      <div className="layout-preview-lines">
        <PreviewLine length="long" />
        <PreviewLine length="short" />
      </div>
    </PreviewPanel>
  );
}

const isDelete = (item: PreviewItem) =>
  item.entry.kind === 'builtin' && item.entry.name === 'delete';

/**
 * The session menu where it shows: a task in Tasks (title and meta lines) with its More menu open
 * below it, aligned to its end (`TaskMoreMenu`): the entries in order, a rule setting the plugin
 * entries apart and another before Delete (`TaskMenuItems`).
 */
export function SessionMenuPreview({ items }: { items: readonly PreviewItem[] }) {
  return (
    <PreviewPanel crop="middle">
      <div className="layout-preview-task" data-open>
        <span className="layout-preview-lines">
          <PreviewLine length="full" />
          <PreviewLine length="short" />
        </span>
        <Button type="button" variant="ghost" size="icon-sm" aria-expanded="true">
          <Ellipsis />
        </Button>
      </div>
      <PreviewMenu align="end">
        <PreviewItems>
          {items.flatMap((item, index) => {
            const previous = items[index - 1];
            const rule = previous && (previous.entry.kind !== item.entry.kind || isDelete(item));
            return [
              rule && <PreviewSeparator key={`rule:${item.id}`} />,
              <PreviewMenuItem key={item.id} item={item} destructive={isDelete(item)} />,
            ];
          })}
        </PreviewItems>
      </PreviewMenu>
    </PreviewPanel>
  );
}
