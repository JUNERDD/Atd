import { useTranslation } from 'react-i18next';
import { Blocks, Zap } from 'lucide-react';
import type { TaskOrigin } from '@atd/agent-contracts';
import { Badge } from '@atd/ui/components/badge';
import { AppOriginBadge } from '../apps/app-origin-badge';
import { useAutomations } from '../automations/use-automations';
import { usePluginLabels } from '../service/use-plugin-labels';
import { useServicePlugins } from '../service/use-service';

/**
 * Marks a history row whose task an automation started, right after its title: the automation's
 * name while it exists, a generic label after it was deleted. The title truncates first; the
 * badge keeps at most half the line, as an app's does.
 */
function AutomationOriginBadge({
  origin,
}: {
  origin: Extract<TaskOrigin, { kind: 'automation' }>;
}) {
  const { t } = useTranslation('tasks');
  const { automations } = useAutomations();
  const name =
    automations?.find(({ automation }) => automation.id === origin.automationId)?.automation.name ??
    t('history.origin.automationUnknown');
  return (
    <Badge
      variant="secondary"
      className="max-w-1/2 shrink-0"
      title={t('history.origin.automation', { name })}
    >
      <Zap aria-hidden="true" />
      <span className="truncate">{name}</span>
    </Badge>
  );
}

/**
 * Marks a history row whose task a plugin's runtime started (`agent.tasks.create`): the plugin's
 * name while it is installed, a generic label after it was removed.
 */
function PluginOriginBadge({ origin }: { origin: Extract<TaskOrigin, { kind: 'plugin' }> }) {
  const { t } = useTranslation('tasks');
  const { plugins } = useServicePlugins();
  const labels = usePluginLabels();
  const plugin = plugins?.find(({ id }) => id === origin.pluginId);
  const name = plugin ? labels.name(plugin) : t('history.origin.pluginUnknown');
  return (
    <Badge
      variant="secondary"
      className="max-w-1/2 shrink-0"
      title={t('history.origin.plugin', { name })}
    >
      <Blocks aria-hidden="true" />
      <span className="truncate">{name}</span>
    </Badge>
  );
}

/** Who started a task the person did not: a user app, an automation, or a plugin. */
export function TaskOriginBadge({ origin }: { origin: TaskOrigin }) {
  switch (origin.kind) {
    case 'app':
      return <AppOriginBadge origin={origin} />;
    case 'automation':
      return <AutomationOriginBadge origin={origin} />;
    case 'plugin':
      return <PluginOriginBadge origin={origin} />;
  }
}
