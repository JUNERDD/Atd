import { PLUGIN_CHANNEL_DATA_MAX_BYTES, type PluginChannelRead } from '@atd/agent-contracts';
import type { Logger } from '../../logging.js';
import type { PluginRuntimes } from '../runtime/index.js';

/** How long a plugin's publications are followed after its embedded surfaces' last request. */
const FOLLOW_MS = 10 * 60_000;

/** Bursts on one channel reach clients as one invalidation per window. */
const ANNOUNCE_WINDOW_MS = 50;

interface Followed {
  stop: () => void;
  timer: NodeJS.Timeout;
  /** Last value per channel. */
  values: Map<string, PluginChannelRead>;
  /** Channels announced at the end of the current window. */
  owed: Set<string>;
  announcing: NodeJS.Timeout | undefined;
}

/**
 * The channel values of plugins with an active embedded surface (C36 R4): while a plugin's
 * surfaces were described, invoked or read a channel in the last `FOLLOW_MS`, the service follows
 * its runtimes' `events.publish` publications, keeps each channel's last value and announces it as
 * `invalidate {scope: 'pluginSurfaces', pluginId, channel}`; hosts then read it. Following keeps a
 * running runtime alive, as `ViewRefreshes` does for views, so it ends with that window, and the
 * values with it. A value larger than `PLUGIN_CHANNEL_DATA_MAX_BYTES` is not kept.
 *
 * Sequence numbers start at the service's start time in milliseconds and grow by one per kept
 * value, so a host that outlives a service restart never takes a new value for an older one.
 */
export class SurfaceChannels {
  private readonly followed = new Map<string, Followed>();
  private seq = Date.now();

  constructor(
    private readonly runtimes: PluginRuntimes,
    private readonly announce: (pluginId: string, channel: string) => void,
    private readonly log: Logger,
  ) {}

  follow(pluginId: string): void {
    const current = this.followed.get(pluginId);
    if (current) clearTimeout(current.timer);
    const timer = setTimeout(() => this.end(pluginId), FOLLOW_MS);
    timer.unref();
    if (current) {
      current.timer = timer;
      return;
    }
    const entry: Followed = {
      stop: () => undefined,
      timer,
      values: new Map(),
      owed: new Set(),
      announcing: undefined,
    };
    this.followed.set(pluginId, entry);
    entry.stop = this.runtimes.subscribe(pluginId, (publication) => {
      if (publication.kind === 'event')
        this.keep(pluginId, entry, publication.channel, publication.data);
    });
  }

  /** The channel's last value, or null with sequence 0 before any. */
  read(pluginId: string, channel: string): PluginChannelRead {
    return this.followed.get(pluginId)?.values.get(channel) ?? { data: null, seq: 0 };
  }

  private keep(pluginId: string, entry: Followed, channel: string, data: unknown): void {
    const bytes = Buffer.byteLength(JSON.stringify(data) ?? 'null', 'utf8');
    if (bytes > PLUGIN_CHANNEL_DATA_MAX_BYTES) {
      this.log.warn('A plugin published a channel value too large for its surfaces.', {
        pluginId,
        channel,
        bytes,
      });
      return;
    }
    this.seq += 1;
    entry.values.set(channel, { data: data ?? null, seq: this.seq });
    entry.owed.add(channel);
    if (entry.announcing) return;
    entry.announcing = setTimeout(() => {
      entry.announcing = undefined;
      const owed = [...entry.owed];
      entry.owed.clear();
      if (this.followed.get(pluginId) === entry)
        for (const name of owed) this.announce(pluginId, name);
    }, ANNOUNCE_WINDOW_MS);
    entry.announcing.unref();
  }

  private end(pluginId: string): void {
    const current = this.followed.get(pluginId);
    if (!current) return;
    clearTimeout(current.timer);
    clearTimeout(current.announcing);
    current.stop();
    this.followed.delete(pluginId);
  }

  // Deleting the entry being visited does not disturb a Map iteration.
  close(): void {
    for (const pluginId of this.followed.keys()) this.end(pluginId);
  }
}
