import type { PluginSurfaceDataParams } from '@atd/agent-contracts';

/**
 * The plugin channels one mounted surface follows (`atd/plugin/subscribe`). Each subscription
 * replaces the last; a newly named channel is read at once, and a followed one again on each
 * `pluginSurfaces` service event that names it (the service invalidates, the host pulls). Only a
 * value newer than the last one pushed for its channel reaches the surface, so reads that finish
 * out of order never move it back. A failed read stays quiet until the next event.
 */
export interface ChannelFollower {
  subscribe: (channels: readonly string[]) => void;
  stop: () => void;
}

export function followChannels(
  pluginId: string,
  push: (params: PluginSurfaceDataParams) => void,
): ChannelFollower {
  let followed = new Set<string>();
  /** The sequence number last pushed per channel. */
  const pushed = new Map<string, number>();
  let stopped = false;
  const read = (channel: string) => {
    const bridge = window.desktop?.service;
    if (!bridge) return;
    void bridge.readPluginSurfaceChannel(pluginId, channel).then(
      ({ data, seq }) => {
        const last = pushed.get(channel);
        if (stopped || !followed.has(channel) || (last !== undefined && seq <= last)) return;
        pushed.set(channel, seq);
        push({ channel, data, seq });
      },
      () => undefined,
    );
  };
  const stopEvents = window.desktop?.service?.onChange((event) => {
    if (
      event.type === 'pluginSurfaces' &&
      event.pluginId === pluginId &&
      followed.has(event.channel)
    )
      read(event.channel);
  });
  return {
    subscribe: (channels) => {
      const next = new Set(channels);
      const added = [...next].filter((channel) => !followed.has(channel));
      followed = next;
      for (const channel of pushed.keys()) if (!next.has(channel)) pushed.delete(channel);
      for (const channel of added) read(channel);
    },
    stop: () => {
      stopped = true;
      stopEvents?.();
    },
  };
}
