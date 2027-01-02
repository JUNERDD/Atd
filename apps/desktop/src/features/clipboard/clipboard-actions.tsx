import { useTranslation } from 'react-i18next';
import { use, useEffect, useRef, useState, type ReactNode } from 'react';
import { Popover, PopoverTrigger } from '@atd/ui/components/popover';
import type { RootFocusEdge } from '../providers/model-config-keys';
import { Button } from '@atd/ui/components/button';
import { Kbd, KbdGroup } from '@atd/ui/components/kbd';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@atd/ui/components/dropdown-menu';
import { Ellipsis, ShieldCheck, CirclePause } from 'lucide-react';
import { useHotkeys } from 'react-hotkeys-hook';
import { isComposingKey } from '@atd/ui/lib/ime';
import { IconButton } from '../../components/icon-button';
import { ItemMenuItem, ItemMenuSeparator } from '../../components/item-menu';
import { clipboard, type Clip } from './records';
import { Commands, offered, type Request } from './use-command';
import { CommandMenu } from './commands';
import { Brand } from './shared';
import { focusClipboardSearch } from './use-clipboard-keys';
import { useActionFooter } from '../../components/use-overlay-footer';

export function ClipDock({
  left,
  children,
  inert,
}: {
  left: ReactNode;
  children?: ReactNode;
  inert?: boolean;
}) {
  const footer = useActionFooter<HTMLElement>();
  return (
    <footer ref={footer} className="overlay-footer clip-dock" inert={inert}>
      <div className="dock-clip">{left}</div>
      {children && (
        <div className="dock-clip">
          <div className="dock-actions glass-interactive glass-control surface-glass">
            {children}
          </div>
        </div>
      )}
    </footer>
  );
}

export function AddToTask({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  const { t } = useTranslation('clipboard');
  return (
    <Button
      className="add-task glass-interactive"
      variant="glass"
      disabled={disabled}
      onClick={onClick}
    >
      <Brand />
      {t('add')}
      <KbdGroup>
        <Kbd>⌘</Kbd>
        <Kbd>↵</Kbd>
      </KbdGroup>
    </Button>
  );
}

// Target detection can finish after the window is visible. Keep the label and
// hit regions stable, including the adjacent command menu's anchor.
export function QuickPasteButton({ item, onClick }: { item: Clip; onClick: () => void }) {
  const { t } = useTranslation('clipboard');
  const [target, setTarget] = useState<string>();
  useEffect(() => clipboard().onTarget(setTarget), []);
  const detail = target
    ? t('pasteTo', { app: target })
    : t('pasteFallbackHint', { kind: t(`type.${item.kind}`) });
  return (
    <Button
      className="paste-action"
      variant="glass-ghost"
      aria-description={detail}
      onClick={onClick}
    >
      {t('quickPaste')}
      <Kbd>↵</Kbd>
    </Button>
  );
}

export function CommandButton({ item, start }: { item: Clip; start: (req: Request) => void }) {
  const [open, menu] = useState(false);
  const [popup, setPopup] = useState<{ id: number; initialFocus: RootFocusEdge | null }>({
    id: 0,
    initialFocus: null,
  });
  const keyboard = useRef<RootFocusEdge | null>(null);
  function openPicker(edge: RootFocusEdge | null) {
    setPopup((p) => ({ id: p.id + 1, initialFocus: edge }));
    menu(true);
  }
  const trigger = useRef<HTMLButtonElement>(null);
  const { t } = useTranslation('clipboard');
  const enabled = offered(item, use(Commands)!.commands).length > 0;
  useHotkeys(
    'meta+k,ctrl+k',
    () => openPicker('first'),
    {
      enabled,
      enableOnFormTags: true,
      preventDefault: true,
      ignoreEventWhen: (e) =>
        e.defaultPrevented ||
        e.repeat ||
        isComposingKey(e) ||
        !!trigger.current?.closest('[inert]') ||
        !trigger.current?.getClientRects().length ||
        !!document.querySelector('[role=dialog],[role=menu]'),
    },
    [enabled],
  );
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) openPicker(keyboard.current);
        else menu(false);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          ref={trigger}
          onClick={(e) => {
            keyboard.current = e.detail === 0 ? 'first' : null;
          }}
          onKeyDown={(e) => {
            if (isComposingKey(e) || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
            e.preventDefault();
            openPicker(e.key === 'ArrowUp' ? 'last' : 'first');
          }}
          className="command-button"
          variant="glass-ghost"
          size="sm"
          disabled={!enabled}
          aria-keyshortcuts="Meta+K Control+K"
        >
          {t('commands')}
          <KbdGroup>
            <Kbd>⌘</Kbd>
            <Kbd>K</Kbd>
          </KbdGroup>
        </Button>
      </PopoverTrigger>
      <CommandMenu
        key={popup.id}
        item={item}
        initialFocus={popup.initialFocus}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          // Ignore the old view's delayed teardown during a drill-in.
          const button = trigger.current;
          if (button?.dataset.state !== 'closed' || button.closest('.hidden')) return;
          focusClipboardSearch();
        }}
        start={(req) => {
          menu(false);
          start(req);
        }}
      />
    </Popover>
  );
}

export function MoreActions({
  privacy,
  paused,
  children,
}: {
  privacy: () => void;
  paused: boolean;
  children?: ReactNode;
}) {
  const { t } = useTranslation('clipboard');
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <IconButton
          variant="glass-ghost"
          label={paused ? t('morePaused') : t('more')}
          tooltip={false}
        >
          {paused ? <CirclePause /> : <Ellipsis />}
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" sideOffset={8} align="end">
        {children}
        {children && <ItemMenuSeparator />}
        <ItemMenuItem onSelect={privacy}>
          <ShieldCheck />
          {t('privacy')}
          {paused && <span className="text-xs text-muted-foreground">{t('paused')}</span>}
        </ItemMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
