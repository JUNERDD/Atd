import { AppWindow, Bot, MessageSquare, Plug } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { rankByQuery } from '@atd/ui/lib/fuzzy-match';
import type {
  ApplicationReference,
  MarketplaceCatalogEntry,
  MemoryUnit,
  PluginSummary,
} from '@atd/agent-contracts';
import type { CommandDefinition } from '../../client/agent/command-schema';
import type { AgentTask } from '../../client/agent/task-schema';
import type { Chip } from '../composer-editor/draft';
import { ApplicationIcon } from '../computer/application-icon';
import type { ComposerEditorCommands } from '../composer-editor/editor-commands';
import { usePluginMentionGroups } from '../plugins/host-view/mention-views';
import type { ExtensionAgentRow, ExtensionMcpRow } from '../service/extension-rows';
import { useMcpStateLabel } from '../service/use-mcp-state-label';
import { orderGroups, type QuickGroup, type QuickOption, type QuickView } from './quick-options';
import { relativeTime } from './relative-time';
import type { TriggerState } from './trigger';
import { useFileGroups } from './use-file-groups';
import { usePluginExtensionGroup } from './use-plugin-extension-group';
import { useSavedGroups } from './use-saved-groups';
import type { ServiceListView } from './use-service-lists';

export type MentionTrigger = Extract<TriggerState, { kind: 'mention' }>;

/** Recent conversations for an empty query; a query searches further back. */
const CONVERSATIONS_RECENT = 5;
const CONVERSATIONS_MATCHES = 20;

/**
 * The `@` panel: files, applications, conversations, MCP servers, subagents, saved commands and memories
 * (use-saved-groups.tsx), and the items of views plugins place here (mention-views.tsx). A pick
 * inserts a chip, or runs a plugin item's action; the references themselves are derived from the
 * chips when the draft is sent. Only conversations
 * with a session transcript can be referenced, and the current task is left out. A source with
 * nothing to offer takes no room; a query that leaves only "Browse files…" gets the empty line.
 * Command instructions offer no files: a command takes them at run time through `{{files}}`.
 */
export function useMentionView({
  trigger,
  open,
  editor,
  tasks,
  taskId,
  attachmentCount,
  agents,
  mcp,
  plugins = { status: 'unavailable' },
  catalog = { status: 'unavailable' },
  commands,
  memories,
  applications = { status: 'unavailable' },
  files: offerFiles,
  accepts = () => true,
}: {
  trigger: MentionTrigger | null;
  /** False while the panel animates out with its last rows. */
  open: boolean;
  editor: ComposerEditorCommands;
  tasks: readonly AgentTask[];
  taskId: string | null;
  attachmentCount: number;
  agents: ServiceListView<ExtensionAgentRow>;
  mcp: ServiceListView<ExtensionMcpRow>;
  plugins?: ServiceListView<PluginSummary>;
  catalog?: ServiceListView<MarketplaceCatalogEntry>;
  /** Snapshot commands; none where the editor offers no command chips. */
  commands: readonly CommandDefinition[];
  memories: ServiceListView<MemoryUnit>;
  /** Installed apps are offered by the composer only, without granting computer access. */
  applications?: ServiceListView<Pick<ApplicationReference, 'bundleId' | 'name'>>;
  /** Whether files and "Browse files…" are offered (the composer). */
  files: boolean;
  /** Whether the editor can hold this chip; items it cannot are not offered. */
  accepts?: (chip: Chip) => boolean;
}): QuickView {
  const { t, i18n } = useTranslation('panel');
  const stateLabel = useMcpStateLabel();
  const query = trigger?.query ?? '';
  const files = useFileGroups({
    enabled: offerFiles && trigger !== null,
    live: offerFiles && open && trigger !== null,
    query,
    editor,
    tasks,
    attachmentCount,
  });
  const saved = useSavedGroups({ query, editor, commands, memories, accepts });
  const extensions = usePluginExtensionGroup({ query, editor, plugins, catalog, mcp, accepts });
  // Plugin views open only where files are offered: the composer, whose panel hosts the view a
  // pick may open.
  const plugin = usePluginMentionGroups({ active: offerFiles && trigger !== null, query, editor });
  if (!trigger || (offerFiles && !files)) return { query, groups: [], empty: null };
  const language = i18n.resolvedLanguage ?? i18n.language;

  // Titles repeat (they come from the first message), so the row tells conversations apart by how
  // far they went and which model answered last. A task without runs has neither to show.
  function describeConversation(task: AgentTask): string {
    const run = task.runs.at(-1);
    if (!run) return '';
    const { model } = run.snapshot;
    const name = 'definition' in model ? model.definition.name : model.modelId;
    const count = task.runs.length;
    return count === 1
      ? t('quickPanel.conversation.turnOne', { model: name })
      : t('quickPanel.conversation.turnMany', { count, model: name });
  }
  const referable = tasks.filter(
    (task) =>
      task.id !== taskId &&
      task.sessionFile !== null &&
      accepts({ kind: 'task', taskId: task.id, title: task.title }),
  );
  const conversations: QuickGroup = {
    id: 'conversations',
    heading: t('quickPanel.groups.conversations'),
    icon: <MessageSquare />,
    options: rankByQuery(referable, query, (task) => ({
      title: task.title,
      description: describeConversation(task),
    }))
      .slice(0, query ? CONVERSATIONS_MATCHES : CONVERSATIONS_RECENT)
      .map(({ item: task, match }): QuickOption => ({
        value: `task:${task.id}`,
        score: match?.score,
        ranges: match?.ranges,
        icon: <MessageSquare />,
        title: task.title,
        description: describeConversation(task) || undefined,
        status: relativeTime(Date.parse(task.updatedAt), language),
        // A title taken from a multi-line first message would break the one-line chip and its text.
        select: () =>
          editor.insertChips([
            { kind: 'task', taskId: task.id, title: task.title.replace(/\s+/g, ' ').trim() },
          ]),
      })),
  };

  const servers =
    mcp.status === 'ready'
      ? mcp.rows.filter(
          (row) =>
            !extensions.coveredPluginIds.has(row.pluginId) &&
            accepts({ kind: 'mcpServer', serverId: row.serverId }),
        )
      : [];
  const mcpGroup: QuickGroup = {
    id: 'mcp',
    heading: t('quickPanel.groups.mcp'),
    icon: <Plug />,
    options: rankByQuery(servers, query, (row) => ({
      title: row.serverId,
      description: row.lastError,
    })).map(({ item: row, match }): QuickOption => ({
      value: `mcp:${row.serverId}`,
      score: match?.score,
      ranges: match?.ranges,
      icon: <Plug />,
      title: row.serverId,
      description: row.lastError || undefined,
      status: stateLabel(row.state),
      // A disabled server offers no tools to prefer, so it stays visible but cannot be picked.
      disabled: row.state === 'disabled',
      select: () => editor.insertChips([{ kind: 'mcpServer', serverId: row.serverId }]),
    })),
  };

  // Only enabled catalog subagents resolve as references; a disabled one would only be refused
  // at send.
  const enabledAgents =
    agents.status === 'ready'
      ? agents.rows.filter((row) => row.enabled && accepts({ kind: 'agent', name: row.name }))
      : [];
  const agentGroup: QuickGroup = {
    id: 'agents',
    heading: t('quickPanel.groups.agents'),
    icon: <Bot />,
    options: rankByQuery(enabledAgents, query, (row) => ({
      title: row.name,
      description: row.description,
    })).map(({ item: row, match }): QuickOption => ({
      value: `agent:${row.name}`,
      score: match?.score,
      ranges: match?.ranges,
      icon: <Bot />,
      title: row.name,
      description: row.description || undefined,
      select: () => editor.insertChips([{ kind: 'agent', name: row.name }]),
    })),
  };

  const applicationGroup: QuickGroup = {
    id: 'applications',
    heading: t('quickPanel.groups.applications'),
    icon: <AppWindow />,
    options: rankByQuery(
      applications.status === 'ready'
        ? applications.rows.filter((app) => accepts({ kind: 'application', ...app }))
        : [],
      query,
      (app) => ({ title: app.name, description: app.bundleId }),
    )
      .slice(0, query ? 20 : 5)
      .map(({ item: app, match }): QuickOption => ({
        value: `application:${app.bundleId}`,
        score: match?.score,
        ranges: match?.ranges,
        icon: <ApplicationIcon bundleId={app.bundleId} />,
        title: app.name,
        description: app.bundleId,
        select: () => editor.insertChips([{ kind: 'application', ...app }]),
      })),
  };

  // A source still answering may yet match, so it is not reported as no match.
  const loading =
    files?.loading ||
    extensions.loading ||
    mcp.status === 'loading' ||
    agents.status === 'loading' ||
    applications.status === 'loading' ||
    saved.loading ||
    plugin.loading;
  const references = [
    applicationGroup,
    conversations,
    extensions.group,
    mcpGroup,
    agentGroup,
    ...saved.groups,
    ...plugin.groups,
  ];
  return {
    query,
    // "Browse files…" ends the list and is never active by default (use-quick-panel.ts), so with
    // no match Enter keeps its composer meaning.
    groups: orderGroups(files ? [...files.lists, ...references, files.browse] : references, query),
    // While the file index is still being built the panel asks again, so matches may yet appear.
    empty: !query
      ? null
      : loading
        ? t('quickPanel.states.loading')
        : files?.settling
          ? t('quickPanel.states.noMatchesYet')
          : t('quickPanel.states.noMatches'),
  };
}
