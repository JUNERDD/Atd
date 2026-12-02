import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { LayerHeader } from '../../agent/transcript/layer-header';
import { useContributions } from '../use-contributions';
import { usePluginView } from '../use-plugin-view';
import {
  closePluginView,
  pushPluginView,
  usePluginViewStack,
  type OpenPluginView,
} from './plugin-view-store';
import { runViewAction, type ViewActionHost } from './view-actions';
import { ViewActionsButton } from './view-menu';
import { ViewNode } from './view-node';
import { ViewFailureMessage, ViewLoading } from './view-states';
import './host-view.css';

/** Plugin names by id, from the contribution entries the window already reads. */
function usePluginNames(): ReadonlyMap<string, string> {
  const { slots } = useContributions();
  return useMemo(() => {
    const names = new Map<string, string>();
    for (const { entries } of slots)
      for (const entry of entries)
        if (entry.kind === 'command') names.set(entry.pluginId, entry.pluginName);
    return names;
  }, [slots]);
}

/**
 * One open view: the way back and "plugin › view" with the view's own actions in its More menu,
 * then its node, progress, or why it cannot be shown. Focus lands in its search field once a list
 * or grid shows, else on the way back; Escape goes back as well.
 */
function PluginViewPane({
  open,
  covered,
  pluginName,
}: {
  open: OpenPluginView;
  covered: boolean;
  pluginName: string;
}) {
  const { t } = useTranslation('plugins');
  const pane = useRef<HTMLDivElement>(null);
  const close = useCallback(() => closePluginView(open.key), [open.key]);
  const view = usePluginView(open.target, close);
  const { state } = view;
  const tree = state.status === 'ready' ? state.tree : null;
  const host: ViewActionHost = {
    pluginId: open.target.pluginId,
    send: view.send,
    push: pushPluginView,
  };
  const focused = useRef(false);
  useEffect(() => {
    if (focused.current || state.status === 'loading' || !pane.current) return;
    focused.current = true;
    const target =
      pane.current.querySelector<HTMLElement>('[cmdk-input]') ??
      pane.current.querySelector<HTMLElement>('.child-header button');
    target?.focus({ preventScroll: true });
  }, [state.status]);
  // Escape goes back, unless a control inside (a menu, a field) used it first.
  useEffect(() => {
    const element = pane.current;
    if (!element) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      close();
    };
    element.addEventListener('keydown', onKey);
    return () => element.removeEventListener('keydown', onKey);
  }, [close]);
  return (
    <div
      ref={pane}
      className="plugin-view-pane"
      data-covered={covered || undefined}
      inert={covered}
    >
      <LayerHeader
        parentTitle={pluginName}
        title={tree?.title ?? open.title}
        backLabel={t('hostView.back')}
        breadcrumbLabel={t('hostView.breadcrumb')}
        onBack={close}
        takeFocus={false}
        actions={
          tree?.actions?.length ? (
            <ViewActionsButton
              label={t('hostView.viewActions')}
              actions={tree.actions}
              pluginName={pluginName}
              onRun={(action) => runViewAction(action, host)}
            />
          ) : null
        }
      />
      {state.status === 'loading' ? (
        <ViewLoading />
      ) : state.status === 'failed' ? (
        <ViewFailureMessage failure={state.failure} onRetry={view.retry} />
      ) : (
        <ViewNode node={state.tree.node} view={view} pluginName={pluginName} host={host} />
      )}
    </div>
  );
}

/**
 * The plugin views open in the task panel (plugin-system T5.6): a layer over the panel body that
 * hides what it covers, the composer included, until its last view closes. Each view keeps its
 * own instance; a pushed view covers the one it came from, which shows again as it was.
 */
export function PluginViewLayer() {
  const stack = usePluginViewStack();
  const names = usePluginNames();
  if (stack.length === 0) return null;
  return (
    <div className="plugin-view-layer">
      {stack.map((open, index) => (
        <PluginViewPane
          key={open.key}
          open={open}
          covered={index < stack.length - 1}
          pluginName={names.get(open.target.pluginId) ?? open.target.pluginId}
        />
      ))}
    </div>
  );
}
