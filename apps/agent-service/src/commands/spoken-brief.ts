import { finalRunAnswer, VOICE_BRIEF_MAX_CHARS, type ServiceBlock } from '@atd/agent-contracts';
import { scanContent } from '../memory/scanner.js';

const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' });

/** The agent proposes a public takeaway. No answer, tool payload or run preview is read aloud
 * by default. Ambiguous material falls back to the renderer's localized delivery status. */
export function publicTakeaway(raw: string): string | undefined {
  const text = raw.trim();
  const normalized = text.normalize('NFKC');
  if (
    !text ||
    text.length > VOICE_BRIEF_MAX_CHARS ||
    !/[\p{Letter}]/u.test(text) ||
    scanContent(text)
  )
    return;
  if ([...sentences.segment(text)].length !== 1) return;
  if (
    /[\p{Control}\p{Format}@<>|\x60#{}\\/[\]*_]|https?:|www\.|[\w-]+\.[a-z]{2,}\b/iu.test(
      normalized,
    )
  )
    return;
  if ((normalized.match(/\p{Number}/gu)?.length ?? 0) >= 5) return;
  if (
    /\b(?:pin|password|passcode|token|secret|credential|otp|address|phone|e-?mail|account|key)\b|验证码|校验码|密码|口令|密钥|令牌|地址|邮箱|电话|手机|账号|身份证|银行卡|私密|保密/iu.test(
      normalized,
    )
  )
    return;
  if (
    /已经?(?:创建|发送|发出|投递|保存|预约|安排|更新|预留|删除|转账|付款|确认|批准|写入|执行|完成)|成功|\b(?:sent|saved|posted|created|booked|approved|published|delivered|deleted|transferred|scheduled|paid|updated|completed|succeeded)\b/iu.test(
      normalized,
    )
  )
    return;
  return text;
}

/** A proposal is useful only when its own completed answer contains it. Never extract text
 * from a failed operation, partial turn, code block, table, link or an in-flight approval. */
export function confirmedTakeaway(
  proposal: string,
  blocks: readonly ServiceBlock[],
  runId: string,
): boolean {
  const own = blocks.filter((block) => block.runId === runId);
  if (
    own.some(
      (b) =>
        (b.kind === 'tool' &&
          (b.status !== 'completed' ||
            (b.name === 'command' ? b.args['operation'] === 'save' : b.permission !== null))) ||
        (b.kind === 'question' && (b.skipped || b.status !== 'completed')),
    )
  )
    return false;
  const last = finalRunAnswer(own, runId);
  if (!last?.complete) return false;
  const answer = last.text;
  if (!answer.includes(proposal) || scanContent(answer)) return false;
  const prose = (s: string) => s.replace(/[\p{Punctuation}\p{Symbol}\s]/gu, '');
  if (prose(answer) === prose(proposal)) return false;
  // Only whole, plain, top-level paragraphs are eligible. A substring could
  // reverse a negation, expose a table cell or be part of quoted instructions.
  const plain = answer.replaceAll('\r\n', '\n');
  for (const paragraph of plain.split(/\n{2,}/)) {
    if (/^\s*(?:`{3}|~{3}|<)/mu.test(paragraph)) return false;
    if (paragraph.trimEnd() === proposal && !/^\s|^[-+~]|^\d+[.)]\s/u.test(paragraph)) return true;
  }
  return false;
}
