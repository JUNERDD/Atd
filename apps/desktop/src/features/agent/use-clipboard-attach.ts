import { useEffect, useEffectEvent, type RefObject } from 'react';
import { MAX_INPUT_CHIPS, MAX_QUOTE_CHARS } from '@atd/agent-contracts';
import { useTranslation } from 'react-i18next';
import { showToast } from '../../components/toast-store';
import { appendChip, quoteChip, type ComposerDraft } from '../composer-editor/draft';
import { focusPanelInput } from './use-panel-window';

/** Keep long quotes intact, including surrogate pairs at a chip boundary. */
function addQuote(draft: ComposerDraft, text: string) {
  const parts: string[] = [];
  for (let start = 0; start < text.length;) {
    let end = start + MAX_QUOTE_CHARS;
    const last = text.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end--;
    parts.push(text.slice(start, end));
    start = end;
  }
  const included = draft.chips.some((_, i) =>
    parts.every((part, j) => {
      const chip = draft.chips[i + j]?.chip;
      return chip?.kind === 'quote' && chip.text === part;
    }),
  );
  if (included) return draft;
  return parts.reduce((next, part) => appendChip(next, quoteChip(part)), draft);
}

/** Files follow resources.imported. An existing mention stays where the user put it. */
export function useClipboardAttach(
  latest: RefObject<{ draft: ComposerDraft; changeDraft: (draft: ComposerDraft) => void }>,
  showComposer: () => void,
) {
  const { t } = useTranslation('clipboard');
  const attach = useEffectEvent((text?: string) => {
    showComposer();
    if (text) {
      const draft = addQuote(latest.current.draft, text);
      if (draft.chips.length > MAX_INPUT_CHIPS) {
        showToast({ kind: 'warning', text: t('draftFull', { count: MAX_INPUT_CHIPS }) });
      } else if (draft !== latest.current.draft) {
        latest.current.changeDraft(draft);
      }
    }
    requestAnimationFrame(focusPanelInput);
  });
  useEffect(() => window.desktop?.onClipboardAttach?.((text) => attach(text)), []);
}
