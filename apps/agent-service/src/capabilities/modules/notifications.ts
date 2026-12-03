import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  AckPluginNoticesRequestSchema,
  MAX_PLUGIN_NOTICES,
  MAX_PLUGIN_NOTICES_PER_PLUGIN,
  parse,
  type CapabilityConsumer,
  type CapabilityPendingRequest,
  type NotificationShowInput,
  type PluginNotice,
  type PluginNoticesResponse,
} from '@atd/agent-contracts';
import { invalidateOffRoute } from '../../invalidate.js';
import { SHELL_ROUTE } from '../../relay-routes.js';
import type { CapabilityNotifier, PluginPermissionSource } from '../authorize.js';
import { capabilityDenied, capabilityGone } from '../errors.js';
import type { ModuleHost } from '../registry.js';

/** Notices the shell has not read within this long are dropped, like task notices. */
export const PLUGIN_NOTICE_TTL_MS = 60 * 60_000;

function pluginIdOf(consumer: CapabilityConsumer): string {
  if (consumer.kind === 'plugin-runtime' || consumer.kind === 'plugin-surface')
    return consumer.pluginId;
  throw capabilityDenied('Only plugins post plugin notices.');
}

/**
 * The plugin notices nobody acknowledged yet (`notifications.show`), in memory only like task and
 * automation notices: a restart drops them. A notice with a plugin's `tag` replaces that plugin's
 * earlier one; each plugin holds at most `MAX_PLUGIN_NOTICES_PER_PLUGIN` and all of them at most
 * `MAX_PLUGIN_NOTICES`, the oldest going first, each for at most `PLUGIN_NOTICE_TTL_MS`. Only the
 * notices of plugins enabled now are served, and the plugin host forgets a plugin's notices when
 * it disables or removes it (`forget`).
 *
 * The shell pulls them after a `pluginNotices` invalidation, decides from the person's
 * preferences and permission whether to post a notification, and acknowledges every notice it
 * read; both routes are shell-only, so a page cannot read or swallow a notice first.
 *
 * It is also the capability layer's notifier (C17): a consent request nobody could be asked for
 * queues a `consentNeeded` notice, one per plugin, which the shell words itself and opens at the
 * plugin's page, where the request is answered. The hook dispatcher queues a `hooksPaused`
 * notice, also worded by the shell, when it pauses a plugin's hooks for a conversation.
 */
export class PluginNotices implements CapabilityNotifier {
  /** Oldest first. */
  private notices: PluginNotice[] = [];
  private announce: () => void = () => undefined;

  constructor(
    private readonly plugins: PluginPermissionSource,
    private readonly now: () => number = Date.now,
  ) {}

  /** The `notifications` module as the service hosts it. */
  module(): ModuleHost<'notifications'> {
    return {
      ops: {
        'notifications.show': {
          run: async (input, { consumer }) => {
            this.show(pluginIdOf(consumer), input);
            return {};
          },
        },
      },
    };
  }

  /** Serves the notices on `app` and announces new ones to its stream clients. */
  serve(app: FastifyInstance): void {
    this.announce = () => invalidateOffRoute(app, { type: 'invalidate', scope: 'pluginNotices' });
    app.get('/v1/plugin-notices', SHELL_ROUTE, async (): Promise<PluginNoticesResponse> => ({
      notices: this.list(),
    }));
    app.post('/v1/plugin-notices/ack', SHELL_ROUTE, async (request, reply) => {
      this.ack(parse(AckPluginNoticesRequestSchema, request.body).ids);
      return reply.code(204).send();
    });
  }

  /**
   * Queues a notice of plugin `pluginId`, named by the plugin's name now (never by its input),
   * which the notification shows as its source.
   */
  show(pluginId: string, input: NotificationShowInput): void {
    const view = this.plugins.view(pluginId);
    if (!view?.enabled) throw capabilityGone(`Plugin ${pluginId} is no longer enabled.`);
    const { title, body, tag } = input;
    const notice: PluginNotice = {
      kind: 'message',
      id: randomUUID(),
      pluginId,
      pluginName: view.name.slice(0, 120) || pluginId.slice(0, 120),
      title,
      ...(body === undefined ? {} : { body }),
      ...(tag === undefined ? {} : { tag }),
      createdAt: new Date(this.now()).toISOString(),
    };
    if (tag !== undefined)
      this.notices = this.notices.filter(
        (item) => item.pluginId !== pluginId || item.kind !== 'message' || item.tag !== tag,
      );
    this.notices.push(notice);
    this.limit(pluginId);
    this.announce();
  }

  /** Keeps the plugin's newest notices within its share and every notice within the caps. */
  private limit(pluginId: string): void {
    const own = this.notices.filter((item) => item.pluginId === pluginId);
    const over = new Set(own.slice(0, -MAX_PLUGIN_NOTICES_PER_PLUGIN));
    if (over.size) this.notices = this.notices.filter((item) => !over.has(item));
    this.prune();
  }

  /**
   * Queues the `consentNeeded` notice of the request's plugin, replacing an unread one, whose
   * modules it keeps (their requests may still wait), so the notice names every module waiting.
   */
  consentNeeded(request: CapabilityPendingRequest): void {
    const { pluginId } = request;
    const earlier = this.notices.flatMap((item) =>
      item.pluginId === pluginId && item.kind === 'consentNeeded' ? item.modules : [],
    );
    this.notices = this.notices.filter(
      (item) => item.pluginId !== pluginId || item.kind !== 'consentNeeded',
    );
    this.notices.push({
      kind: 'consentNeeded',
      id: randomUUID(),
      pluginId,
      pluginName: request.pluginName.slice(0, 120),
      requestId: request.id,
      modules: [...new Set([...earlier, request.module])].slice(-16),
      createdAt: new Date(this.now()).toISOString(),
    });
    this.limit(pluginId);
    this.announce();
  }

  /**
   * Queues the `hooksPaused` notice of plugin `pluginId`, which the shell words in the app's
   * language, replacing an unread one of the same plugin.
   */
  hooksPaused(pluginId: string): void {
    const view = this.plugins.view(pluginId);
    if (!view?.enabled) throw capabilityGone(`Plugin ${pluginId} is no longer enabled.`);
    this.notices = this.notices.filter(
      (item) => item.pluginId !== pluginId || item.kind !== 'hooksPaused',
    );
    this.notices.push({
      kind: 'hooksPaused',
      id: randomUUID(),
      pluginId,
      pluginName: view.name.slice(0, 120) || pluginId.slice(0, 120),
      createdAt: new Date(this.now()).toISOString(),
    });
    this.limit(pluginId);
    this.announce();
  }

  /**
   * Follows the waiting requests after consents changed: an unread `consentNeeded` notice keeps
   * only the modules still waiting (`waiting`, by plugin) and goes once none is.
   */
  settleConsents(waiting: ReadonlyMap<string, readonly string[]>): void {
    this.notices = this.notices.flatMap((item): PluginNotice[] => {
      if (item.kind !== 'consentNeeded') return [item];
      const modules = item.modules.filter((module) => waiting.get(item.pluginId)?.includes(module));
      return modules.length ? [{ ...item, modules }] : [];
    });
  }

  /** The unacknowledged notices of enabled plugins, oldest first. */
  list(): PluginNotice[] {
    this.prune();
    return this.notices.filter((notice) => this.plugins.view(notice.pluginId)?.enabled === true);
  }

  /** Forgets the notices the shell read, shown or not; unknown ids are ignored. */
  ack(ids: readonly string[]): void {
    const read = new Set(ids);
    this.notices = this.notices.filter((notice) => !read.has(notice.id));
  }

  /** Forgets every notice of a plugin the plugin host disabled or removed. */
  forget(pluginId: string): void {
    this.notices = this.notices.filter((notice) => notice.pluginId !== pluginId);
  }

  private prune(): void {
    const cutoff = this.now() - PLUGIN_NOTICE_TTL_MS;
    this.notices = this.notices
      .filter((notice) => Date.parse(notice.createdAt) >= cutoff)
      .slice(-MAX_PLUGIN_NOTICES);
  }
}
