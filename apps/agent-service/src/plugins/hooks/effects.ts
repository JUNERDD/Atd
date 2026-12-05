import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import {
  PLUGIN_EFFECT_ENTRY,
  PLUGIN_HOOK_LIMITS,
  type PluginEffect,
  type PluginEffectRecord,
} from '@atd/agent-contracts';

/**
 * Plugin effects in the transcript (C30): each one the person should see is one
 * `app-plugin-effect` entry in the session the call or message belongs to. The projection joins
 * an entry with a call id to that call's tool block and shows the others where they stand
 * (transcript-lookups.ts, transcript.ts). Hooks and plugin rules write them alike.
 */

/** The plugin an effect names, as the run froze it. */
export interface EffectSubject {
  pluginId: string;
  pluginName: string;
}

/** The call an effect is on: a codemode script's nested call shows on the script's own call. */
export interface EffectCall {
  toolCallId?: string | undefined;
  parentToolCallId?: string | undefined;
}

/** Writes one effect entry in a session. */
export type AppendEffect = (record: PluginEffectRecord) => void;

/** One effect record; `reason` is the plugin's own text, cut to its contract's bound. */
export function effectRecord(
  subject: EffectSubject,
  effect: PluginEffect,
  call: EffectCall = {},
  reason?: string,
): PluginEffectRecord {
  // A nested call's id (`<script call>/<n>`) never shows as a block; its script's call does.
  const toolCallId = call.parentToolCallId ?? call.toolCallId;
  return {
    effect,
    pluginId: subject.pluginId,
    pluginName: subject.pluginName.slice(0, 256) || subject.pluginId,
    ...(toolCallId === undefined ? {} : { toolCallId }),
    ...(reason ? { reason: reason.slice(0, PLUGIN_HOOK_LIMITS.reason) } : {}),
    at: Date.now(),
  };
}

/** Effects written into the session `pi` belongs to (the parent's or a child's). */
export function sessionEffects(pi: Pick<ExtensionAPI, 'appendEntry'>): AppendEffect {
  return (record) => pi.appendEntry(PLUGIN_EFFECT_ENTRY, record);
}
