import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  parse,
  PluginFileHandlerListSchema,
  PluginFileHandoffResponseSchema,
  type PluginFileHandler,
} from '@atd/agent-contracts';
import type { FileRef } from '../../client/agent/task-schema';
import type { ServiceBridge } from '../../client/service/ipc';
import { bridgeKeys } from '../../lib/bridge-cache';
import { queryClient } from '../../lib/query-client';
import { serviceListQuery, useServiceStatus } from '../service/use-service';

/**
 * The plugin triggers that take opened files (decisions U5). Kept under the plugins key, so the
 * service's `extensions` change and a reconnect read it again with the plugin list; an object
 * segment so no plugin id can name it.
 */
const HANDLERS_KEY = [...bridgeKeys.plugins, { list: 'fileHandlers' }] as const;

const readHandlers = (bridge: ServiceBridge) =>
  bridge.pluginFileHandlers().then((value) => parse(PluginFileHandlerListSchema, value).handlers);

/**
 * Whether a trigger takes files of this media type: one of its types exactly, or `type/*`. Stored
 * attachments carry the canonical lower-case type (`attachmentMime`), as the service maps the
 * declared ones.
 */
function takesType(handler: PluginFileHandler, mime: string): boolean {
  return handler.mimeTypes.some((type) =>
    type.endsWith('/*') ? mime.startsWith(type.slice(0, -1)) : type === mime,
  );
}

/**
 * The triggers that take a file of type `mime`, in the order the service lists them. Empty until
 * the list loads, without the desktop bridge, while the service is away, and after a failed read,
 * which stays quiet: a file chip then simply offers no hand-off.
 */
export function usePluginFileHandlers(mime: string): PluginFileHandler[] {
  const { status } = useServiceStatus();
  const { data } = useQuery(
    {
      ...serviceListQuery(HANDLERS_KEY, readHandlers, status?.state === 'connected'),
      // The bridge cache reloads it; every chip of the window shares one read.
      staleTime: Infinity,
      meta: { errorToast: false },
    },
    queryClient,
  );
  return useMemo(() => data?.filter((handler) => takesType(handler, mime)) ?? [], [data, mime]);
}

/** Hands one attachment to a plugin's trigger; the chip and its file stay in the draft. */
export async function sendFileToPlugin(handler: PluginFileHandler, file: FileRef): Promise<void> {
  const bridge = window.desktop?.service;
  if (!bridge) throw new Error('Open the desktop app to manage the service.');
  const answer = await bridge.sendFilesToPlugin({
    id: handler.pluginId,
    trigger: handler.trigger,
    resourceIds: [file.id],
  });
  parse(PluginFileHandoffResponseSchema, answer);
}

/** How a failed hand-off reads to the person; every other failure is `other`. */
export type HandoffFailure =
  | 'blocked'
  | 'trust'
  | 'failed'
  | 'unavailable'
  | 'timeout'
  | 'pluginError'
  | 'other';

const FAILURES = new Map<string, HandoffFailure>([
  ['runtime_blocked', 'blocked'],
  ['trust_required', 'trust'],
  ['runtime_failed', 'failed'],
  ['runtime_unavailable', 'unavailable'],
  ['runtime_timeout', 'timeout'],
  ['plugin_error', 'pluginError'],
]);

/**
 * The failure a hand-off error reports, from the service's error code (C26). A resource the
 * trigger does not take (`bad_request`, `conflict`) and anything else is `other`.
 */
export function handoffFailure(error: unknown): HandoffFailure {
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  return (typeof code === 'string' ? FAILURES.get(code) : undefined) ?? 'other';
}
