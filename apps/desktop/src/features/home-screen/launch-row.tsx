import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { keyedShortcuts } from '@atd/agent-contracts';
import { useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import { Toolbar, ToolbarButton } from '@atd/ui/components/toolbar';
import { Tooltip, TooltipContent, TooltipTrigger } from '@atd/ui/components/tooltip';
import { cn } from '@atd/ui/lib/utils';
import type { CommandDefinition } from '../../client/agent/command-schema';
import { StripNav } from '../../components/strip-nav';
import { useStripScroll } from '../../components/use-strip-scroll';
import { preloadPanelView } from '../agent/panel-view-loaders';
import { FirstShortcut } from '../commands/first-shortcut';
import { PluginGlyph } from '../plugins/plugin-glyph';
import { usePluginLabels } from '../service/use-plugin-labels';
import { useServicePlugins } from '../service/use-service';
import './launch-row.css';

/** The full fade over a clipped end, from the scroller's edge (`--strip-fade`, launch-row.css). */
const STRIP_CLEAR_PX = 52;

/**
 * The home screen's launch row, directly above the composer: every enabled command in settings
 * order as a 28px text pill in a sideways strip (use-strip-scroll.ts), which takes only the room
 * its pills need, so a short row stays packed to the start. The row is one Tab stop: ←/→ and
 * Home/End walk its pills, each marked `data-home-pill` for the home screen's own ↑/↓/Esc
 * traversal, which the row leaves to its owner. A pill's tooltip says what it leaves out on hover
 * or keyboard focus: the command's description and first shortcut, and any name its label cannot
 * show. A plugin's command shows its icon (or the plugin's initial) and says which plugin it comes
 * from. Tooltips stay closed while the strip is dragged or glides. Renders nothing without an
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
  const { track, content, edges, settled, motion, page } = useStripScroll({
    clear: STRIP_CLEAR_PX,
    onRevealed: (pill) => {
      const id = pill.dataset.commandId;
      if (id) setTip(id);
    },
  });
  const available = commands.filter((command) => command.enabled);
  const sources = usePluginNames();
  if (available.length === 0) return null;
  const quiet = motion !== null;

  return (
    <Toolbar aria-label={t('launch.label')} className="launch-row">
      <div
        className="strip launch-strip"
        data-clip-start={edges.start || undefined}
        data-clip-end={edges.end || undefined}
        data-settled={settled || undefined}
      >
        <div
          ref={track}
          className="strip-track launch-strip-track scrollbar-none overflow-x-auto overflow-y-hidden select-none"
          data-dragging={motion === 'drag' || undefined}
        >
          <div ref={content} className="launch-strip-content">
            {available.map((command) => (
              <CommandPill
                key={command.id}
                command={command}
                source={
                  command.pluginId === undefined ? null : (sources.get(command.pluginId) ?? null)
                }
                // One tooltip shows at a time, and none while the strip moves.
                open={tip === command.id}
                quiet={quiet}
                onOpenChange={(open) => {
                  if (open && !quiet) setTip(command.id);
                  else if (!open) setTip((current) => (current === command.id ? null : current));
                }}
                onChoose={onChoose}
              />
            ))}
          </div>
        </div>
        <StripNav edges={edges} page={page} tooltipSide="top" />
      </div>
    </Toolbar>
  );
}

/** The installed plugins' names by id, for the pills of their commands. */
function usePluginNames(): ReadonlyMap<string, string> {
  const { plugins } = useServicePlugins();
  const labels = usePluginLabels();
  return new Map((plugins ?? []).map((plugin) => [plugin.id, labels.name(plugin)]));
}

/**
 * What a command's pill leaves out: its description, the plugin it comes from (`source`) and its
 * first shortcut's keys, or null.
 */
function commandDetail(command: CommandDefinition, source: string | null, from: string): ReactNode {
  const description = command.description.trim();
  if (!description && source === null && keyedShortcuts(command).length === 0) return null;
  return (
    <>
      {description && <span>{description}</span>}
      {source !== null && <span className="text-background/70">{from}</span>}
      <FirstShortcut command={command} />
    </>
  );
}

/**
 * One command's outline pill: a plugin command's icon, then its name, which truncates past a set
 * width (launch-row.css) and stays its accessible name. Its tooltip, opened and closed by the
 * row, shows the command's detail and, measured as it opens, the name when the pill cannot show it
 * all; with neither, there is no tooltip.
 */
function CommandPill({
  command,
  source,
  open,
  quiet,
  onOpenChange,
  onChoose,
}: {
  command: CommandDefinition;
  /** The name of the plugin the command comes from; null for the user's own command. */
  source: string | null;
  open: boolean;
  quiet: boolean;
  onOpenChange: (open: boolean) => void;
  onChoose: (id: string) => void;
}) {
  const { t } = useTranslation('panel');
  const labelRef = useRef<HTMLSpanElement>(null);
  const [clipped, setClipped] = useState(false);
  const detail = commandDetail(command, source, t('slots.from', { name: source ?? '' }));
  const hasTip = detail !== null || clipped;
  useEffect(() => {
    if (open && !hasTip) onOpenChange(false);
  }, [open, hasTip, onOpenChange]);
  return (
    <Tooltip
      open={open && hasTip}
      disabled={quiet}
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
            {command.pluginId !== undefined && (
              <PluginGlyph icon={command.icon} name={source ?? command.name} />
            )}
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
