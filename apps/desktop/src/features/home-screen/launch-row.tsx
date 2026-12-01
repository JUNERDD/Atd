import { useRef, useState, type ReactElement, type ReactNode } from 'react';
import { keyedShortcuts } from '@atd/agent-contracts';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import { Toolbar, ToolbarButton } from '@atd/ui/components/toolbar';
import { Tooltip, TooltipContent, TooltipTrigger } from '@atd/ui/components/tooltip';
import { cn } from '@atd/ui/lib/utils';
import type { CommandDefinition } from '../../client/agent/command-schema';
import { IconButton } from '../../components/icon-button';
import { preloadPanelView } from '../agent/panel-view-loaders';
import { FirstShortcut } from '../commands/first-shortcut';
import { useStripScroll } from './use-strip-scroll';
import './launch-row.css';

/**
 * The home screen's launch row, directly above the composer: every enabled command in settings
 * order as a 28px text pill in a sideways strip (use-strip-scroll.ts), which takes only the room
 * its pills need, so a short row stays packed to the start. The row is one Tab stop: ←/→ and
 * Home/End walk its pills, each marked `data-home-pill` for the home screen's own ↑/↓/Esc
 * traversal, which the row leaves to its owner. A pill's tooltip says what it leaves out on hover
 * or keyboard focus: the command's description and first shortcut, and any name its label cannot
 * show. Tooltips stay closed while the strip is dragged or glides. Renders nothing without an
 * enabled command.
 */
export function LaunchRow({
  commands,
  onChoose,
}: {
  /** All commands; the row shows the enabled ones in settings order. */
  commands: CommandDefinition[];
  onChoose: (id: string) => void;
}): ReactElement | null {
  const { t } = useTranslation('panel');
  const [tip, setTip] = useState<string | null>(null);
  const { track, content, edges, motion, page } = useStripScroll((pill) => {
    const id = pill.dataset.commandId;
    if (id) setTip(id);
  });
  const available = commands.filter((command) => command.enabled);
  if (available.length === 0) return null;
  const quiet = motion !== null;

  return (
    <Toolbar aria-label={t('launch.label')} className="launch-row">
      <div
        className="launch-strip"
        data-clip-start={edges.start || undefined}
        data-clip-end={edges.end || undefined}
      >
        <div
          ref={track}
          className="launch-strip-track scrollbar-none overflow-x-auto overflow-y-hidden select-none"
          data-dragging={motion === 'drag' || undefined}
        >
          <div ref={content} className="launch-strip-content">
            {available.map((command) => (
              <CommandPill
                key={command.id}
                command={command}
                // One tooltip shows at a time, and none while the strip moves.
                open={tip === command.id && !quiet}
                onOpenChange={(open) => {
                  if (open && !quiet) setTip(command.id);
                  else if (!open) setTip((current) => (current === command.id ? null : current));
                }}
                onChoose={onChoose}
              />
            ))}
          </div>
        </div>
        {/* Pointer affordances only: the keyboard reveals pills by moving between them, so these
            stay out of the tab order and leave focus where it is. */}
        {edges.start && (
          <IconButton
            label={t('launch.scrollBack')}
            size="icon-xs"
            tooltipSide="top"
            tabIndex={-1}
            data-side="start"
            className="launch-strip-nav"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => page(-1)}
          >
            <ChevronLeft />
          </IconButton>
        )}
        {edges.end && (
          <IconButton
            label={t('launch.scrollForward')}
            size="icon-xs"
            tooltipSide="top"
            tabIndex={-1}
            data-side="end"
            className="launch-strip-nav"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => page(1)}
          >
            <ChevronRight />
          </IconButton>
        )}
      </div>
    </Toolbar>
  );
}

/** What a command's pill leaves out: its description and first shortcut's keys, or null. */
function commandDetail(command: CommandDefinition): ReactNode {
  const description = command.description.trim();
  if (!description && keyedShortcuts(command).length === 0) return null;
  return (
    <>
      {description && <span>{description}</span>}
      <FirstShortcut command={command} />
    </>
  );
}

/**
 * One command's outline pill: its name, which truncates past a set width (launch-row.css) and
 * stays its accessible name. Its tooltip, opened and closed by the row, shows the command's detail
 * and, measured as it opens, the name when the pill cannot show it all; with neither, there is no
 * tooltip.
 */
function CommandPill({
  command,
  open,
  onOpenChange,
  onChoose,
}: {
  command: CommandDefinition;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChoose: (id: string) => void;
}) {
  const labelRef = useRef<HTMLSpanElement>(null);
  const [clipped, setClipped] = useState(false);
  const detail = commandDetail(command);
  const hasTip = detail !== null || clipped;
  return (
    <Tooltip
      open={open && hasTip}
      onOpenChange={(next) => {
        if (!next) {
          onOpenChange(false);
          return;
        }
        const node = labelRef.current;
        const cut = node !== null && node.scrollWidth > node.clientWidth;
        setClipped(cut);
        if (detail !== null || cut) onOpenChange(true);
      }}
    >
      <ToolbarButton asChild>
        <TooltipTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            data-home-pill
            data-command-id={command.id}
            onPointerEnter={() => preloadPanelView('input')}
            onFocus={() => preloadPanelView('input')}
            onClick={() => onChoose(command.id)}
          >
            <span ref={labelRef} className="launch-pill-label min-w-0 truncate">
              {command.name}
            </span>
          </Button>
        </TooltipTrigger>
      </ToolbarButton>
      {hasTip && (
        <TooltipContent
          side="top"
          sideOffset={4}
          className="flex-col items-start has-data-[slot=kbd]:pr-3"
        >
          {clipped && <span className={cn(detail !== null && 'font-medium')}>{command.name}</span>}
          {detail}
        </TooltipContent>
      )}
    </Tooltip>
  );
}
