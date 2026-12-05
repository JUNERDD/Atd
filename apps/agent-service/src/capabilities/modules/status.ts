import type { FastifyInstance } from 'fastify';
import type {
  CapabilityConsumer,
  StatusItem,
  StatusItemsResponse,
  StatusSetInput,
} from '@atd/agent-contracts';
import { invalidateOffRoute } from '../../invalidate.js';
import { RENDERER_ROUTE } from '../../relay-routes.js';
import { TrailingFlush } from '../../trailing-flush.js';
import type { StatusDefaults } from '../../plugins/contributions/status-defaults.js';
import type { PluginPermissionSource } from '../authorize.js';
import { capabilityDenied } from '../errors.js';
import type { ModuleHost } from '../registry.js';

/** A plugin updating its item often (a timer) announces at most this often. */
const ANNOUNCE_WINDOW_MS = 250;

function pluginIdOf(consumer: CapabilityConsumer): string {
  if (consumer.kind === 'plugin-runtime' || consumer.kind === 'plugin-surface')
    return consumer.pluginId;
  throw capabilityDenied('Only plugins set status items.');
}

/**
 * Each plugin's menu bar status item as it last set it (`status.set`), in memory only: a plugin
 * sets it again once its runtime starts. Served over each enabled plugin's default item (its
 * `statusItem` component or a command placed in `statusItems`, C31), field by field, with the
 * service id of the command a click runs. Only enabled plugins' items are served, and the plugin
 * host clears a plugin's item when it disables or removes it (`clear`). Changes are announced as
 * a `statusItems` invalidation (plugin and command changes are announced by the contributions
 * routes); the renderer reads `GET /v1/status-items` and hands the items to the shell with the
 * other native slots (plan T5.8).
 */
export class StatusItems {
  private readonly items = new Map<string, StatusItem>();
  private announce: () => void = () => undefined;
  private readonly changed = new TrailingFlush(() => this.announce(), ANNOUNCE_WINDOW_MS);

  constructor(
    private readonly plugins: PluginPermissionSource,
    private readonly defaults: () => Promise<StatusDefaults>,
    private readonly now: () => number = Date.now,
  ) {}

  /** The `status` module as the service hosts it. */
  module(): ModuleHost<'status'> {
    return {
      ops: {
        'status.set': {
          run: async (input, { consumer }) => {
            this.set(pluginIdOf(consumer), input);
            return {};
          },
        },
      },
    };
  }

  /** Serves the items on `app` and announces changes to its stream clients. */
  serve(app: FastifyInstance): void {
    this.announce = () => invalidateOffRoute(app, { type: 'invalidate', scope: 'statusItems' });
    app.addHook('onClose', async () => this.changed.cancel());
    app.get('/v1/status-items', RENDERER_ROUTE, async (): Promise<StatusItemsResponse> => ({
      items: this.list(await this.defaults()),
    }));
  }

  /** Replaces plugin `pluginId`'s whole item; without text and symbol it clears it. */
  set(pluginId: string, input: StatusSetInput): void {
    const { text, symbol, command } = input;
    if (!text && symbol === undefined) {
      this.clear(pluginId);
      return;
    }
    const current = this.items.get(pluginId);
    const same =
      current !== undefined &&
      current.text === (text || undefined) &&
      current.symbol === symbol &&
      current.command === command;
    if (same) return;
    this.items.set(pluginId, {
      pluginId,
      ...(text ? { text } : {}),
      ...(symbol === undefined ? {} : { symbol }),
      ...(command === undefined ? {} : { command }),
      updatedAt: new Date(this.now()).toISOString(),
    });
    this.changed.schedule();
  }

  /** Drops the item of a plugin that cleared it, or that the plugin host disabled or removed. */
  clear(pluginId: string): void {
    if (this.items.delete(pluginId)) this.changed.schedule();
  }

  /** The items of enabled plugins: their defaults in catalog order, then items set without one. */
  list(defaults: StatusDefaults): StatusItem[] {
    const pluginIds = new Set([...defaults.items.keys(), ...this.items.keys()]);
    return [...pluginIds].flatMap((pluginId): StatusItem[] => {
      if (this.plugins.view(pluginId)?.enabled !== true) return [];
      const item = { pluginId, ...defaults.items.get(pluginId), ...this.items.get(pluginId) };
      const commandId = item.command && defaults.commandId(pluginId, item.command);
      return [commandId ? { ...item, commandId } : item];
    });
  }
}
