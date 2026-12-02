import type { CapabilityConsumer, InvalidateFrame, UiOpenInput } from '@atd/agent-contracts';
import {
  CapabilityFailure,
  capabilityDenied,
  capabilityUnavailable,
} from '../../capabilities/errors.js';
import type { ModuleHost } from '../../capabilities/registry.js';
import { userCommandRunning } from '../../commands/plugin-dispatch.js';
import type { Logger } from '../../logging.js';
import { PluginHost } from '../host.js';
import { componentsOfKind } from '../kind-components.js';

export interface UiModuleDeps {
  dataDir: string;
  log: Logger;
  /** Sends the `pluginOpen` frame to every client; only the panel window acts on it. */
  announce: (frame: InvalidateFrame) => void;
}

/** Surface types `ui.open` opens: the overlay layer's, and native windows and panels. */
const OPENABLE = new Set(['overlay', 'window', 'panel']);

function refuseUnlessRunning(dataDir: string, pluginId: string): void {
  if (!userCommandRunning(dataDir, pluginId))
    throw capabilityDenied(
      'A plugin opens its own views and surfaces only while a command you started is running.',
    );
}

/** The calling plugin's own effective target; failures name what is wrong with it. */
async function checkTarget(
  deps: UiModuleDeps,
  pluginId: string,
  target: UiOpenInput['target'],
): Promise<void> {
  const view = await (await PluginHost.for(deps.dataDir, deps.log)).view();
  const [kind, name] =
    target.kind === 'view'
      ? (['view', target.view] as const)
      : (['surface', target.surface] as const);
  const found = componentsOfKind(view, kind).find(
    ({ plugin, component }) => plugin.id === pluginId && component.name === name,
  );
  if (!found) throw new CapabilityFailure('not_found', `This plugin has no ${kind} "${name}".`);
  if (found.component.kind === 'surface' && !OPENABLE.has(found.component.type))
    throw capabilityDenied(
      `A ${found.component.type} surface cannot be opened; only overlay, window and panel surfaces can.`,
    );
  if (!found.item.enabled)
    throw capabilityUnavailable(`The ${kind} "${name}" is turned off or cannot be used now.`);
}

function runtimePlugin(consumer: CapabilityConsumer): string {
  if (consumer.kind !== 'plugin-runtime')
    throw capabilityDenied('Only a plugin runtime opens its own views and surfaces.');
  return consumer.pluginId;
}

/**
 * The `ui` module as the service hosts it (C37 U6, plan T6.9): `ui.open` lets a plugin's runtime
 * open one of its own host views or surfaces while a command of that plugin the user started is
 * running (commands/plugin-dispatch.ts tracks that window), and never from a trigger, an event or
 * background work. The target must be the caller's own, enabled, and a view or an `overlay`,
 * `window` or `panel` surface; the service then announces `invalidate {scope: 'pluginOpen'}` and
 * the panel opens it. The broker has already checked that the plugin declares `ui.open`.
 */
export function uiModule(deps: UiModuleDeps): ModuleHost<'ui'> {
  return {
    ops: {
      'ui.open': {
        run: async ({ target, context }, { consumer, signal }) => {
          const pluginId = runtimePlugin(consumer);
          refuseUnlessRunning(deps.dataDir, pluginId);
          await checkTarget(deps, pluginId, target);
          signal.throwIfAborted();
          // The command may have answered while the catalog was read.
          refuseUnlessRunning(deps.dataDir, pluginId);
          deps.announce({
            type: 'invalidate',
            scope: 'pluginOpen',
            pluginId,
            target,
            ...(context === undefined ? {} : { context }),
          });
          return {};
        },
      },
    },
  };
}
