import { hookModeMismatch, isPluginHookEvent, PLUGIN_HOOK_EVENT_SPECS } from '@atd/agent-contracts';
import type { PluginDiagnostic } from '@atd/plugin-kit';
import type { PluginView } from '../host.js';
import { componentsOfKind } from '../kind-components.js';

/**
 * Hook subscriptions in a mode their event does not run in (C35). Plugin-kit accepts any mode for
 * any event, because the host owns which events and modes exist (plugin-hooks.ts); the service
 * runs each event in its one mode and never runs the other (frozen-set.ts `freezeHooks`). Such a
 * subscription is a mistake in the plugin, reported on its page, never a permission to consent
 * to (consent-changes.ts). An event this build does not dispatch is not one: the permissions list
 * shows it as unsupported.
 */

/** Whether `hook` names an event this build dispatches, in the mode that event does not run. */
export const hasWrongMode = hookModeMismatch;

/** One warning per hook of plugin `pluginId` whose mode its event does not run. */
export function hookModeDiagnostics(view: PluginView, pluginId: string): PluginDiagnostic[] {
  return componentsOfKind(view, 'hook').flatMap(({ plugin, component }): PluginDiagnostic[] => {
    const { event, mode } = component;
    if (plugin.id !== pluginId || !isPluginHookEvent(event)) return [];
    const runs = PLUGIN_HOOK_EVENT_SPECS[event].mode;
    if (runs === mode) return [];
    return [
      {
        level: 'warning',
        code: 'invalid-component',
        message: `Hook "${component.name}" never runs: ${event} hooks run in ${runs} mode, not ${mode}.`,
        path: component.source,
        component: { kind: 'hook', name: component.name },
      },
    ];
  });
}
