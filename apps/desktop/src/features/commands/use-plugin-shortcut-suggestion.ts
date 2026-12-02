import { useMutation, useQuery } from '@tanstack/react-query';
import {
  parse,
  PluginShortcutListResponseSchema,
  type PluginShortcutDecisionRequest,
  type PluginShortcutSuggestion,
} from '@atd/agent-contracts';
import { bridgeKeys, wireServiceBridge } from '../../lib/bridge-cache';
import { messageOf } from '../../lib/errors';
import { queryClient } from '../../lib/query-client';

/**
 * Every plugin command's suggested shortcut. Kept under the plugins key, so the service's
 * `extensions` change (a plugin turned off or removed) reads it again with the plugin list; an
 * object segment so no plugin id can name it.
 */
const SUGGESTIONS_KEY = [...bridgeKeys.plugins, { list: 'shortcutSuggestions' }] as const;

function suggestionsOf(value: unknown): PluginShortcutSuggestion[] {
  return parse(PluginShortcutListResponseSchema, value).suggestions;
}

/**
 * The suggested shortcut of the plugin command `commandId`, or null when its plugin suggests none,
 * with the person's decision on it. A decision answers every suggestion, which replaces the cached
 * list; its failure (keys another shortcut took meanwhile, a plugin that changed) shows in place.
 */
export function usePluginShortcutSuggestion(commandId: string) {
  const bridge = window.desktop?.service;
  const { data } = useQuery(
    {
      queryKey: SUGGESTIONS_KEY,
      queryFn: async () => {
        if (!bridge) throw new Error('Open the desktop app to manage the service.');
        wireServiceBridge(bridge);
        return suggestionsOf(await bridge.pluginShortcuts());
      },
      enabled: Boolean(bridge),
      // Without the list the editor just shows no suggestion.
      meta: { errorToast: false },
    },
    queryClient,
  );
  const decision = useMutation(
    {
      mutationFn: async (value: PluginShortcutDecisionRequest['decision']) => {
        if (!bridge) throw new Error('Open the desktop app to manage the service.');
        return suggestionsOf(await bridge.decidePluginShortcut(commandId, value));
      },
      onSuccess: (suggestions) => queryClient.setQueryData(SUGGESTIONS_KEY, suggestions),
      meta: { errorToast: false },
    },
    queryClient,
  );
  return {
    suggestion: data?.find((item) => item.commandId === commandId) ?? null,
    decide: (value: PluginShortcutDecisionRequest['decision']) => {
      if (!decision.isPending) decision.mutate(value);
    },
    pending: decision.isPending,
    error: decision.error ? messageOf(decision.error) : '',
  };
}
