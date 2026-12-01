import type { TFunction } from 'i18next';
import { WEB_FETCH_TOOL } from '@atd/agent-contracts';
import type { TaskActivity } from '../../client/agent/bridge';
import { mcpProxy } from '../agent/transcript/mcp-proxy';
import { plainInline } from '../agent/transcript/thinking-excerpt';
import { toolStepKey, toolTarget } from '../agent/transcript/tool-copy';
import { urlLabel } from '../agent/transcript/tool-target';
import type { HomeSession } from './session-order';

/** Markdown that opens a line: heading, quote and list markers, and a task box. */
const LEADING_MARKS = /^(?:#{1,6}\s+|>\s*|(?:[-*+]|\d+[.)])\s+|\[[ xX]\]\s+)+/;

/**
 * Model-written markdown, already on one line (an answer's opening, a reply's last line), as the
 * plain text a card line shows: the opening markers go, and the rest is reduced to its text as
 * a reasoning excerpt is (`plainInline`).
 */
function plainLine(markdown: string): string {
  return plainInline(markdown.replace(LEADING_MARKS, ''));
}

/** A tool step as its transcript row names it: the call's label, then what it acts on. */
function toolStep(tool: string, args: Record<string, unknown>, t: TFunction<'tasks'>): string {
  const proxy = mcpProxy(tool);
  const key = toolStepKey(tool, args);
  const label = key ? t(key) : (proxy?.tool ?? tool);
  const target = toolTarget(tool, args) ?? proxy?.server ?? null;
  if (!target) return label;
  return `${label} · ${tool === WEB_FETCH_TOOL ? urlLabel(target) : target}`;
}

/**
 * What a card says beside its status: the latest step while the run works, the oldest request
 * while it waits, the answer's opening once it completed, and the reason once it failed or was
 * interrupted. Requests and errors are runtime text, shown as written; replies and answers are
 * markdown, shown as plain text. Empty when nothing is known, such as a step from before the page
 * loaded: the status tag then stands alone.
 */
export function sessionActivity(
  { run }: HomeSession,
  activity: TaskActivity | undefined,
  t: TFunction<'tasks'>,
): string {
  switch (run.status) {
    case 'running': {
      const step = activity?.step;
      if (!step) return '';
      return step.kind === 'tool' ? toolStep(step.tool, step.args, t) : plainLine(step.text);
    }
    case 'awaiting_confirmation':
    case 'awaiting_input':
      return activity?.request?.title ?? '';
    case 'completed':
      return run.answerPreview ? plainLine(run.answerPreview) : '';
    case 'failed':
    case 'interrupted':
    case 'unknown':
      return run.error;
    case 'queued':
    case 'stopping':
    case 'stopped':
    case 'cancelled':
      return '';
  }
}
