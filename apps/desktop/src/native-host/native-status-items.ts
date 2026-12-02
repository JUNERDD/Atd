import { getStatusItems, listPlugins } from '@atd/agent-client';
import type { PluginSummary, StatusItem } from '@atd/agent-contracts';
import type { CallParams, NativeBridge } from '../native-bridge/client';
import type { NativeConnection } from './native-connection';

/** Items `statusItems.set` takes; the shell shows no more. */
const MAX_STATUS_ITEMS = 32;
/** What the bridge takes as an item id (plugin-kit `PLUGIN_ID_PATTERN`). */
const PLUGIN_ID = /^[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/;
/** An SF Symbol name the bridge takes; the shell still drops one the system lacks. */
const SYMBOL = /^[a-z0-9.]+$/;
const MAX_LABEL_LENGTH = 256;

/**
 * The menu bar items the shell draws (C31): each enabled plugin's status item, in the service's
 * order, named by its plugin (the item's accessible name and tooltip) and running the command a
 * click names. A symbol the bridge would refuse is left out rather than refusing the whole list.
 */
export function statusItemsParams(
  items: readonly StatusItem[],
  plugins: readonly PluginSummary[],
): CallParams<'statusItems.set'> {
  const names = new Map(plugins.map((plugin) => [plugin.id, plugin.displayName || plugin.name]));
  return {
    items: items
      .filter((item) => PLUGIN_ID.test(item.pluginId))
      .slice(0, MAX_STATUS_ITEMS)
      .map((item) => ({
        id: item.pluginId,
        ...(item.text === undefined ? {} : { title: item.text }),
        ...(item.symbol !== undefined && SYMBOL.test(item.symbol) ? { symbol: item.symbol } : {}),
        label: (names.get(item.pluginId) || item.pluginId).slice(0, MAX_LABEL_LENGTH),
        commandId: item.commandId ?? null,
      })),
  };
}

/**
 * The panel's side of the plugin menu bar items: it reads them (`GET /v1/status-items`) with the
 * plugin list on every stream connection, again on each `statusItems` invalidation and on each
 * `extensions` one (a plugin renamed, enabled or removed), and pushes the whole list to the shell.
 * Only the newest read applies; a failed read keeps what the shell shows until the next one. The
 * first list always goes, an unchanged one is not pushed again, and pushes run one at a time. The
 * shell clears the items itself when the panel's page goes away.
 */
export function nativeStatusItems(bridge: NativeBridge, connection: NativeConnection): void {
  let requested = 0;
  /** The list the shell last took. */
  let pushed: string | null = null;
  let queue = Promise.resolve();
  const push = (params: CallParams<'statusItems.set'>) => {
    const signature = JSON.stringify(params);
    queue = queue
      .then(async () => {
        if (signature === pushed) return;
        await bridge.call('statusItems.set', params);
        pushed = signature;
      })
      .catch((error: unknown) => {
        console.error('The native shell did not take the plugin status items:', error);
      });
  };
  const reload = () => {
    const seq = ++requested;
    const options = connection.options();
    void Promise.all([getStatusItems(options), listPlugins(options)]).then(
      ([status, list]) => {
        if (seq === requested) push(statusItemsParams(status.items, list.plugins));
      },
      () => undefined,
    );
  };
  connection.onInvalidate((frame) => {
    if (frame.scope === 'statusItems' || frame.scope === 'extensions') reload();
  });
  connection.onConnected(reload);
}
