import type { ServiceBlock } from './snapshot.js';
import { ANSWER_PREVIEW_CHARS } from './task.js';

export type AnswerBlock =
  | Pick<
      Extract<ServiceBlock, { kind: 'assistant' }>,
      'kind' | 'runId' | 'timestamp' | 'text' | 'streaming' | 'stopReason' | 'error'
    >
  | Pick<Exclude<ServiceBlock, { kind: 'assistant' }>, 'kind' | 'runId'>;

export interface FinalAnswerOptions {
  /**
   * When true, skips trailing non-assistant blocks (`tool`, `question`, `user`) and empty aborted
   * assistant blocks to read the last non-empty assistant message of a stopped or settled turn.
   * When false (default), trailing tool/question/user activity means no final answer exists yet.
   */
  allowTrailingActivity?: boolean;
}

export interface FinalRunAnswer {
  text: string;
  streaming: boolean;
  complete: boolean;
}

/** Cuts `value` to at most `max` UTF-16 code units without splitting a surrogate pair. */
export function clampText(value: string, max: number): string {
  if (max <= 0) return '';
  if (value.length <= max) return value;
  const unit = value.charCodeAt(max - 1);
  return value.slice(0, unit >= 0xd800 && unit <= 0xdbff ? max - 1 : max);
}

/** Single-paragraph opening of a run's final answer (`TaskRun.answerPreview`). */
export function answerPreview(answer: string): string | undefined {
  const paragraph = answer.replace(/\s+/g, ' ').trim();
  if (!paragraph) return undefined;
  if (paragraph.length <= ANSWER_PREVIEW_CHARS) return paragraph;
  return `${clampText(paragraph, ANSWER_PREVIEW_CHARS - 1).trimEnd()}…`;
}

/**
 * Extracts a run's final assistant message, joining contiguous parts that share one Pi message
 * timestamp. When `runId` is omitted, reads across the provided turn slice.
 */
export function finalRunAnswer(
  blocks: readonly AnswerBlock[],
  runId?: string,
  options?: FinalAnswerOptions,
): FinalRunAnswer | undefined {
  const allowTrailingActivity = options?.allowTrailingActivity === true;
  const parts: string[] = [];
  let timestamp: number | undefined;
  let complete = true;
  let streaming = false;
  for (let index = blocks.length - 1; index >= 0; index--) {
    const block = blocks[index];
    if (!block || (runId !== undefined && block.runId !== runId)) continue;
    if (
      (timestamp !== undefined || !allowTrailingActivity) &&
      (block.kind === 'tool' || block.kind === 'question' || block.kind === 'user')
    )
      break;
    if (block.kind !== 'assistant') continue;
    if (timestamp === undefined && allowTrailingActivity && !block.text.trim()) continue;
    if (timestamp !== undefined && timestamp !== block.timestamp) break;
    timestamp = block.timestamp;
    parts.push(block.text);
    if (block.streaming || block.stopReason === null) streaming = true;
    if (block.error || block.stopReason !== 'stop') complete = false;
  }
  const text = parts.reverse().join('');
  return text.trim() ? { text, streaming, complete: complete && !streaming } : undefined;
}

/** Final non-empty assistant text of a turn or run, tolerating trailing tool or abort activity. */
export function finalAnswerText(
  blocks: readonly AnswerBlock[],
  runId?: string,
  options: FinalAnswerOptions = { allowTrailingActivity: true },
): string {
  return finalRunAnswer(blocks, runId, options)?.text ?? '';
}

export function finalVoiceAnswer(
  blocks: readonly AnswerBlock[],
  runId: string,
): FinalRunAnswer | undefined {
  return finalRunAnswer(blocks, runId);
}

export const voiceAnswerPreview = answerPreview;
