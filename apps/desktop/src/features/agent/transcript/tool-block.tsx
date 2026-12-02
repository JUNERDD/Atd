import { createElement, useState } from 'react';
import { Blocks, Plug } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Shimmer } from '@atd/ui/components/ai-elements/shimmer';
import { cn } from '@atd/ui/lib/utils';
import { COMPUTER_TOOL } from '@atd/agent-contracts';
import type { ConfirmationRequest } from '../../../client/agent/permission-schema';
import type { BlockOf } from '../../../client/agent/transcript-schema';
import { ActivityRow } from './activity-row';
import { NestedConfirmation } from './codemode-call';
import { ComputerForegroundTag } from './computer-outcome';
import { mcpProxy } from './mcp-proxy';
import { outcomeKey } from './permission-copy';
import { PluginEffectLines } from './plugin-effect-line';
import { pluginToolLabel } from './plugin-tool';
import { PermissionNote, ToolBody } from './tool-body';
import {
  appDetails,
  hasToolDetail,
  memoryTypeKey,
  statusLabelKey,
  toolIcon,
  toolStepKey,
  toolTarget,
} from './tool-copy';
import { ToolRowSummary } from './tool-row-summary';
import { toolSummary } from './tool-summary';
import { presentTarget } from './tool-target';
import { useComputerRow, type ComputerRow } from './use-computer-row';

/** Tools whose target is a file or search subject, shown as the read-style chip. */
const CHIP_TOOLS: ReadonlySet<string> = new Set(['read', 'write', 'edit', 'grep', 'find', 'ls']);

/**
 * One step of the agent's work. The leading icon names the tool type and swaps to the expanding
 * chevron on hover (see `ActivityRow.Icon`); the verb reads at full strength, the file target sits
 * in a chip, and no trailing status icon is rendered — the row reads the same settled or failed.
 * A recorded permission outcome reads in the row's detail, which it makes expandable on its own;
 * the row shows only a decline, since rows carry no failure mark and it says why nothing ran.
 * A completed row adds a compact trailing summary of what the call did (`toolSummary`), so rows
 * of different tools read differently at a glance; commands and patterns read in the code face.
 * A computer action the host completed in the foreground adds a Foreground tag at the same edge.
 * What plugins did to the call reads in a line each under the row, expanded or not.
 */
interface ToolBlockProps {
  block: BlockOf<'tool'>;
  confirmation?: ConfirmationRequest | undefined;
  forceOpen?: boolean;
}

export function ToolBlock(props: ToolBlockProps) {
  return props.block.name === COMPUTER_TOOL ? (
    <ComputerToolBlock {...props} />
  ) : (
    <ToolRow {...props} computer={null} />
  );
}

/** Only computer rows read task runs and the host's live computer progress. */
function ComputerToolBlock(props: ToolBlockProps) {
  const computer = useComputerRow(props.block);
  return <ToolRow {...props} computer={computer} />;
}

function ToolRow({
  block,
  confirmation,
  forceOpen,
  computer,
}: ToolBlockProps & { computer: ComputerRow | null }) {
  const { t } = useTranslation('tasks');
  const [open, setOpen] = useState(Boolean(forceOpen));
  const expanded = Boolean(forceOpen) || open;
  // A plugin's tool reads by its title on its plugin, and an MCP call as its own tool on its
  // server, like the card each expands into. The details decide before the name: a plugin's MCP
  // tool carries plugin details once it completes.
  const plugin = pluginToolLabel(block);
  const proxy = plugin ? null : mcpProxy(block.name);
  const Icon = proxy ? Plug : plugin ? Blocks : toolIcon(block.name);
  const label = toolStepKey(block.name, block.args);
  // A computer call reads by its operation and the host's live phase (use-computer-row.ts).
  const title = computer?.title ?? (label ? t(label) : (proxy?.tool ?? plugin?.tool ?? block.name));
  // A published app reads by its name and version (`Daily notes · v3`); its card follows at the
  // turn's end with the turn's other saved items (artifact-cards.tsx).
  const app = appDetails(block);
  const target =
    (computer ? computer.target : null) ??
    (app ? `${app.name} · v${app.version}` : null) ??
    toolTarget(block.name, block.args) ??
    proxy?.server ??
    plugin?.plugin ??
    null;
  // What the call looked at or changed — a file, a search pattern, a folder — sits in a chip.
  const chip = CHIP_TOOLS.has(block.name) && target !== null;
  // A refused launch still names its agents, so the row keeps the failure beside them: the group
  // title leaves the call out of its dispatch count and the row must not read as a launch.
  const rawTarget =
    target && block.name === 'subagent' && block.status === 'failed'
      ? `${target} · ${t(statusLabelKey(block.status))}`
      : target;
  // A memory saved without a name has no target yet; its row names the type it saves.
  const typeKey = memoryTypeKey(block.name, block.args);
  const outcome = confirmation ? undefined : block.permission?.outcome;
  // A codemode row's request may be one of its nested calls' (turns.ts): the step that asks shows
  // it, and this row keeps the waiting summary.
  const nested = confirmation?.toolCallId === block.callId ? undefined : confirmation;
  // A decline is the one outcome the row keeps, standing in for a missing target when there is one.
  const declined = outcome === 'declined' ? t(outcomeKey(outcome)) : null;
  // A pending approval reads as tool name plus waiting text; the decision lives in the composer
  // popover. Settled calls carry a decline on the row and every outcome in the detail.
  const waiting = confirmation ? t('permission.waitingApproval') : null;
  // A running computer call's title already says what happens, so it adds no status word.
  const status = computer && block.status === 'running' ? '' : t(statusLabelKey(block.status));
  const meta = waiting ?? (typeKey ? t(typeKey) : (rawTarget ?? declined ?? status));
  const mark =
    declined && meta !== declined ? (
      <ActivityRow.Meta className="permission-chip" title={declined}>
        {declined}
      </ActivityRow.Meta>
    ) : null;
  // An action the host completed in the foreground carries a tag at the row's trailing edge, where
  // the decline mark and the summary sit; the tag keeps its width and the target truncates first.
  const delivery = computer?.foreground ? <ComputerForegroundTag /> : null;
  // The plain target, presented for its kind: code face, readable URL, full value in the tooltip.
  const shown = target !== null && meta === target ? presentTarget(block, target) : null;
  const metaText = shown?.text ?? meta;
  const summary = toolSummary(block);
  const running = block.status === 'running';
  // While running the whole line reads as one live unit: the meta joins the title inside a
  // single shimmer via plain string concatenation, instead of sitting beside it as static
  // text. Settled rows keep the split title/meta layout below.
  const heading =
    running && meta ? (
      <>
        <ActivityRow.Title className="flex-initial" title={block.name}>
          <Shimmer as="span">{`${title} ${metaText}`}</Shimmer>
        </ActivityRow.Title>
        {mark}
      </>
    ) : (
      <>
        {/*
         * `flex-initial` overrides the generic `flex-1` title so it hugs the verb; the summary meta
         * is itself `flex: 1` (see `agent.css`) and fills the rest of the row at the same text size,
         * unless a summary follows it, when it hugs its text (`tool-row.css`). Both truncate, and
         * the title shrinks first on narrow rows.
         */}
        <ActivityRow.Title className="flex-initial" title={block.name}>
          {running ? <Shimmer as="span">{title}</Shimmer> : title}
        </ActivityRow.Title>
        {/* No file glyph in the chip: the row's leading icon already names the tool. */}
        <ActivityRow.Meta
          className={cn(
            chip ? 'tool-chip' : 'activity-meta',
            shown?.code && 'tool-row-code font-mono',
            summary && 'tool-row-hug',
          )}
          title={shown?.title ?? meta}
        >
          {metaText}
        </ActivityRow.Meta>
        {summary && <ToolRowSummary summary={summary} />}
        {delivery}
        {mark}
      </>
    );
  // No detail to expand into: the same row frame without a trigger, so hover offers no
  // expanding chevron. The icon box keeps its geometry via `chevron={false}`.
  if (!hasToolDetail(block) && !outcome) {
    return (
      <div className="tool-block">
        <ActivityRow.Root status={block.status}>
          <div className="activity-row-static">
            <ActivityRow.Icon chevron={false}>
              {createElement(Icon, { className: 'row-icon', strokeWidth: 1.75 })}
            </ActivityRow.Icon>
            {heading}
          </div>
          <PluginEffectLines effects={block.pluginEffects} />
        </ActivityRow.Root>
      </div>
    );
  }
  return (
    <div className="tool-block">
      <ActivityRow.Root open={expanded} onOpenChange={setOpen} status={block.status}>
        <ActivityRow.Trigger>
          <ActivityRow.Icon>
            {createElement(Icon, { className: 'row-icon', strokeWidth: 1.75 })}
          </ActivityRow.Icon>
          {heading}
        </ActivityRow.Trigger>
        <PluginEffectLines effects={block.pluginEffects} />
        <ActivityRow.Content>
          <ActivityRow.Body className="tool-body">
            <NestedConfirmation value={nested}>
              <ToolBody block={block} />
            </NestedConfirmation>
            {outcome && <PermissionNote outcome={outcome} />}
          </ActivityRow.Body>
        </ActivityRow.Content>
      </ActivityRow.Root>
    </div>
  );
}
