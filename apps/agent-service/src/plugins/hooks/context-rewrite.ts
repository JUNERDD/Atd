import type { ContextWithSystemEvent } from '@earendil-works/pi-coding-agent';
import { Compile } from 'typebox/compile';
import {
  PLUGIN_HOOK_LIMITS,
  PluginHookResultSchemas,
  type PluginHookResult,
} from '@atd/agent-contracts';
import { contentText } from '../../transcript.js';

/**
 * `context.rewrite` (design §5, trusted runtimes only): a hook sees the latest messages of one
 * model request and answers which of them the request keeps, in order, with new text for a user
 * message or new user messages between them. Everything older than the payload's window, and the
 * leading system message, stays as it is. An answer is applied only when the request it produces
 * stays well formed: it keeps every system message and the last message, a kept call keeps its
 * results and a kept result its call; otherwise it changes nothing.
 */

type ContextMessage = ContextWithSystemEvent['messages'][number];
type Rewrite = PluginHookResult<'context.rewrite'>;

const RewriteValidator = Compile(PluginHookResultSchemas['context.rewrite']);
export const isRewrite = (value: unknown): value is Rewrite => RewriteValidator.Check(value);

/** One message as the payload shows it. */
interface PayloadMessage {
  index: number;
  role: 'user' | 'assistant' | 'toolResult' | 'system';
  text: string;
  toolCalls?: string[];
}

function roleOf(message: ContextMessage): PayloadMessage['role'] {
  const { role } = message;
  return role === 'user' || role === 'assistant' || role === 'toolResult' ? role : 'system';
}

/** The call ids an assistant message makes. */
function callIdsOf(message: ContextMessage): string[] {
  if (message.role !== 'assistant') return [];
  return message.content.flatMap((part) => (part.type === 'toolCall' ? [part.id] : []));
}

function resultCallId(message: ContextMessage): string | null {
  return message.role === 'toolResult' ? message.toolCallId : null;
}

/** The window a hook sees: indices after the leading system message, the latest ones last. */
export function rewriteWindow(messages: readonly ContextMessage[]): {
  start: number;
  payload: PayloadMessage[];
  truncated: boolean;
} {
  const first = messages[0]?.role === 'system' ? 1 : 0;
  const start = Math.max(first, messages.length - PLUGIN_HOOK_LIMITS.messages);
  const payload = messages.slice(start).map((message, offset) => {
    const calls = callIdsOf(message);
    const text = 'content' in message ? contentText(message.content) : '';
    return {
      index: start + offset,
      role: roleOf(message),
      text: text.slice(0, PLUGIN_HOOK_LIMITS.message),
      ...(calls.length ? { toolCalls: calls } : {}),
    };
  });
  return { start, payload, truncated: start > first };
}

/** A user message with `text` in place of its text parts; its images stay. */
function withText(message: ContextMessage, text: string): ContextMessage | null {
  if (message.role !== 'user') return null;
  const images =
    typeof message.content === 'string'
      ? []
      : message.content.filter((part) => part.type === 'image');
  return { ...message, content: [{ type: 'text', text }, ...images] };
}

/**
 * The request's messages after `answer`, or null when the answer would leave it malformed (see
 * the module comment). `start` is the window's first index (`rewriteWindow`).
 */
export function applyRewrite(
  messages: readonly ContextMessage[],
  start: number,
  answer: Rewrite,
): ContextMessage[] | null {
  const kept = new Set<number>();
  const rebuilt: ContextMessage[] = [];
  let last = start - 1;
  for (const entry of answer.messages) {
    if (!('keep' in entry)) {
      rebuilt.push({
        role: 'user',
        content: [{ type: 'text', text: entry.text }],
        timestamp: Date.now(),
      });
      continue;
    }
    const message = messages[entry.keep];
    if (!message || entry.keep <= last || entry.keep < start) return null;
    last = entry.keep;
    kept.add(entry.keep);
    if (entry.text === undefined) {
      rebuilt.push(message);
      continue;
    }
    const changed = withText(message, entry.text);
    if (!changed) return null;
    rebuilt.push(changed);
  }
  if (!wellFormed(messages, start, kept)) return null;
  return [...messages.slice(0, start), ...rebuilt];
}

/** Every system message and the last one kept; calls and their results kept together. */
function wellFormed(
  messages: readonly ContextMessage[],
  start: number,
  kept: Set<number>,
): boolean {
  if (!kept.has(messages.length - 1)) return false;
  const callAt = new Map<string, number>();
  messages.forEach((message, index) => {
    for (const id of callIdsOf(message)) callAt.set(id, index);
  });
  for (let index = start; index < messages.length; index += 1) {
    const message = messages[index];
    if (!message) continue;
    if (roleOf(message) === 'system' && !kept.has(index)) return false;
    const callId = resultCallId(message);
    if (callId === null) continue;
    const call = callAt.get(callId);
    // A call before the window is kept, so its result must be too.
    const callKept = call === undefined || call < start || kept.has(call);
    if (callKept !== kept.has(index)) return false;
  }
  return true;
}
