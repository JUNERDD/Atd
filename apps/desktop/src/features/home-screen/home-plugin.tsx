import { useMemo } from 'react';
import type { HomeEmptyCandidate } from '@atd/agent-contracts';
import { pushPluginView } from '../plugins/host-view/plugin-view-store';
import type { ViewActionHost } from '../plugins/host-view/view-actions';
import { ViewNode } from '../plugins/host-view/view-node';
import { ViewFailureMessage, ViewLoading } from '../plugins/host-view/view-states';
import { PluginSurfaceFrame } from '../plugins/surfaces/plugin-surface-frame';
import { usePluginView } from '../plugins/use-plugin-view';

/** The home has nothing to close: a view that closes itself stays until the user leaves. */
const stay = () => {};

/**
 * A plugin's home view in the welcome's place: its node, progress, or why it cannot be shown. A
 * `push` action opens the next view in the panel overlay, whose way back returns to the home.
 */
function HomeHostView({ candidate }: { candidate: Extract<HomeEmptyCandidate, { kind: 'view' }> }) {
  const { pluginId, view: name, pluginName } = candidate;
  const target = useMemo(() => ({ pluginId, view: name }), [pluginId, name]);
  const view = usePluginView(target, stay);
  const { state } = view;
  const host: ViewActionHost = { pluginId, send: view.send, push: pushPluginView };
  if (state.status === 'loading') return <ViewLoading />;
  if (state.status === 'failed')
    return <ViewFailureMessage failure={state.failure} onRetry={view.retry} />;
  return <ViewNode node={state.tree.node} view={view} pluginName={pluginName} host={host} />;
}

/**
 * What the user chose to fill the home's empty state (U7, Settings › Interface layout › Home): a
 * plugin's home view, or its `homeEmpty` surface, whose messages start a new task that the panel
 * then shows. It takes the welcome block's place, named by its title.
 */
export function HomePlugin({
  candidate,
  onOpenTask,
}: {
  candidate: HomeEmptyCandidate;
  /** Shows the task a surface's message started, as the panel shows any new task. */
  onOpenTask: (taskId: string) => void;
}) {
  return (
    <section className="home-plugin" data-kind={candidate.kind} aria-label={candidate.title}>
      {candidate.kind === 'surface' ? (
        <PluginSurfaceFrame
          pluginId={candidate.pluginId}
          surface={candidate.surface}
          placement={{ type: 'homeEmpty', onOpenTask }}
          title={candidate.title}
        />
      ) : (
        <HomeHostView candidate={candidate} />
      )}
    </section>
  );
}
