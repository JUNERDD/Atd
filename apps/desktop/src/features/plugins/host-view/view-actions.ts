import type { HostViewAction, HostViewEvent } from '@atd/agent-contracts';
import { showErrorToast, showToast } from '../../../components/toast-store';
import i18n from '../../../i18n';
import type { PluginViewTarget } from './view-session';

/** An action that runs when chosen; a `menu` only opens its submenu. */
export type LeafAction = Exclude<HostViewAction, { kind: 'menu' }>;

/** What running an action needs from the place that shows the view. */
export interface ViewActionHost {
  pluginId: string;
  /** Sends the view an event (an `event` action's `action`). */
  send: (event: HostViewEvent) => void;
  /** Opens another of the plugin's views (a `push` action). */
  push: (target: PluginViewTarget, title: string) => void;
}

/** The item and section an action belongs to, which its `action` event names. */
export interface ActionPlace {
  item?: string;
  section?: string;
}

/**
 * Runs one action of a host view: sends the plugin an `action` event, copies text (confirmed by a
 * toast), opens an http(s) link in the browser, or opens another of the plugin's views with the
 * action's `argument` in its `load` context.
 */
export function runViewAction(action: LeafAction, host: ViewActionHost, place: ActionPlace = {}) {
  switch (action.kind) {
    case 'event':
      host.send({ type: 'action', action: action.id, ...place });
      return;
    case 'copy':
      void window.desktop?.agent
        .copy(action.text)
        .then(() => showToast({ kind: 'info', text: i18n.t('plugins:hostView.copied') }))
        .catch(showErrorToast);
      return;
    case 'url':
      void window.desktop?.agent.openLink(action.url).catch(showErrorToast);
      return;
    case 'push':
      host.push(
        {
          pluginId: host.pluginId,
          view: action.view,
          ...(action.argument === undefined ? {} : { context: { argument: action.argument } }),
        },
        action.title,
      );
      return;
  }
}
