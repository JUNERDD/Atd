import { createElement } from 'react';
import {
  Ban,
  CirclePause,
  FilePenLine,
  MessageSquareText,
  PencilLine,
  ShieldQuestionMark,
  TextQuote,
  type LucideIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PluginEffect, ToolPluginEffect } from '@atd/agent-contracts';
import type { BlockOf } from '../../../client/agent/transcript-schema';
import { PluginLink } from './plugin-link';
import './plugin-effect.css';

/** Display cap for a plugin's reason; the full sentence stays in the tooltip. */
const REASON_PREVIEW_CHARS = 200;

/**
 * Each effect's glyph and sentence, without and with the plugin's reason. A `changedMessage`
 * carries a reason only when the hook answered the message itself (`handled`, the reply), so
 * its two sentences say different things.
 */
const EFFECT_COPY = {
  blocked: { icon: Ban, plain: 'pluginEffect.blocked', reason: 'pluginEffect.blockedReason' },
  asked: {
    icon: ShieldQuestionMark,
    plain: 'pluginEffect.asked',
    reason: 'pluginEffect.askedReason',
  },
  changedInput: {
    icon: PencilLine,
    plain: 'pluginEffect.changedInput',
    reason: 'pluginEffect.changedInputReason',
  },
  changedResult: {
    icon: FilePenLine,
    plain: 'pluginEffect.changedResult',
    reason: 'pluginEffect.changedResultReason',
  },
  addedContext: {
    icon: TextQuote,
    plain: 'pluginEffect.addedContext',
    reason: 'pluginEffect.addedContextReason',
  },
  changedMessage: {
    icon: MessageSquareText,
    plain: 'pluginEffect.changedMessage',
    reason: 'pluginEffect.changedMessageReason',
  },
  paused: { icon: CirclePause, plain: 'pluginEffect.paused', reason: 'pluginEffect.pausedReason' },
} as const satisfies Record<PluginEffect, { icon: LucideIcon; plain: string; reason: string }>;

/**
 * One thing a plugin did, as "<Plugin> <what it did>": the name links to the plugin's page and
 * the sentence carries the plugin's own reason as written (never translated). Both languages
 * read name first, so the name stays its own element beside the sentence.
 */
export function PluginEffectLine({ effect }: { effect: ToolPluginEffect }) {
  const { t } = useTranslation('tasks');
  const copy = EFFECT_COPY[effect.effect];
  const reason = effect.reason?.trim();
  const sentence = reason ? t(copy.reason, { reason }) : t(copy.plain);
  const shown =
    reason && reason.length > REASON_PREVIEW_CHARS
      ? t(copy.reason, { reason: `${reason.slice(0, REASON_PREVIEW_CHARS)}…` })
      : sentence;
  return (
    <div className="plugin-effect-line" data-effect={effect.effect}>
      <span className="plugin-effect-icon" aria-hidden="true">
        {createElement(copy.icon)}
      </span>
      <PluginLink pluginId={effect.pluginId} name={effect.pluginName} className="shrink-0" />
      <span className="plugin-effect-text" title={shown === sentence ? undefined : sentence}>
        {shown}
      </span>
    </div>
  );
}

/** What plugins did to one call, under its row, in the order they did it. */
export function PluginEffectLines({
  effects,
}: {
  effects: readonly ToolPluginEffect[] | undefined;
}) {
  if (!effects?.length) return null;
  return (
    <div className="flex min-w-0 flex-col">
      {effects.map((effect, index) => (
        <PluginEffectLine key={`${effect.pluginId}:${effect.effect}:${index}`} effect={effect} />
      ))}
    </div>
  );
}

/** A plugin effect that belongs to no call: a line of its own in the turn. */
export function PluginEffectBlock({ block }: { block: BlockOf<'pluginEffect'> }) {
  const { effect, pluginId, pluginName, reason } = block;
  return (
    <PluginEffectLine effect={{ effect, pluginId, pluginName, ...(reason ? { reason } : {}) }} />
  );
}
