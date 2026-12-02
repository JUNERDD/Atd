import { useMemo } from 'react';
import { Blocks } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useTaskViews } from '../../agent/generative-views/view-fold';
import type { PluginToolRenderer } from '../../agent/transcript/plugin-tool-renderer';
import { ToolCard } from '../../agent/transcript/tool-card';
import { PluginSurfaceFrame } from './plugin-surface-frame';
import { toolContext } from './tool-context';
import { useSurfaceDescription } from './use-surface-description';

type ToolCardProps = Parameters<PluginToolRenderer>[0];

/**
 * A plugin tool's call drawn by its `toolRenderer` surface (tool card Family=Plugin surface): the
 * card's header names the tool and its plugin and copies the result the agent read, and its body
 * frames the revision that answered the call with the call as context, pushing the call again as
 * it changes. The surface's messages go to the transcript's task. A renderer the service reports
 * unavailable (switched off, its revision collected) or of another type leaves the call to the
 * generic card.
 */
export function PluginSurfaceToolCard({ block, details, fallback }: ToolCardProps) {
  const { t } = useTranslation('tasks');
  const description = useSurfaceDescription(details.pluginId, details.renderer, details.revision);
  const taskId = useTaskViews()?.taskId ?? null;
  const context = useMemo(() => toolContext(block, details.tool), [block, details.tool]);
  const shown = description.data;
  if (shown && (shown.state === 'unavailable' || shown.type !== 'toolRenderer')) return fallback;
  const tool = details.title || details.tool;
  return (
    <ToolCard.Root>
      <ToolCard.Header
        icon={<Blocks />}
        label={
          <span className="font-mono" title={tool}>
            {tool}
          </span>
        }
        meta={details.pluginName}
        copyText={block.status === 'running' ? block.partial : block.output}
      />
      <ToolCard.Body scroll="none" size="lg">
        <PluginSurfaceFrame
          pluginId={details.pluginId}
          surface={details.renderer}
          revision={details.revision}
          placement={{ type: 'toolRenderer', context, taskId }}
          title={tool}
          bordered
        />
      </ToolCard.Body>
      {block.status === 'interrupted' && (
        <ToolCard.Footer>{t('activity.interruptedNote')}</ToolCard.Footer>
      )}
    </ToolCard.Root>
  );
}
