import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { samePageSelection, type PageSelection } from '../messages/page-selection.ts';
import { extensionPlatform } from '../platform.ts';
import type { ActivePage } from './model.ts';
import type { PanelChannel } from './use-panel-channel.ts';

export type AttachmentNotice = 'confirm' | 'unavailable' | 'changed';

interface Website {
  tabId: number;
  url: string;
}

function matches(page: ActivePage, target: Website): boolean {
  return page.kind === 'web' && page.tabId === target.tabId && page.url === target.url;
}

interface Ticket extends Website {
  ticket: string;
}

/** Windows attaches one explicitly chosen document while macOS keeps its page chip behavior. */
export function usePageAttachment(
  page: ActivePage,
  prepare: PanelChannel['preparePage'],
  remember: (tabId: number, selection: PageSelection) => void,
) {
  const windows = extensionPlatform.os === 'windows';
  const [included, setIncluded] = useState(!windows);
  const [chosen, setChosen] = useState<(PageSelection & Website) | undefined>();
  const [ticket, setTicket] = useState<Ticket>();
  const [notice, setNotice] = useState<AttachmentNotice>();
  const [busy, setBusy] = useState(false);
  const latest = useRef(page);
  useLayoutEffect(() => {
    latest.current = page;
  }, [page]);
  const attempt = useRef(0);

  const verified =
    chosen !== undefined &&
    matches(page, chosen) &&
    page.kind === 'web' &&
    samePageSelection(page.selection, chosen);
  const confirmation = ticket !== undefined && matches(page, ticket) ? ticket : undefined;
  if (chosen !== undefined && !verified) {
    setChosen(undefined);
    setNotice('changed');
  }
  if (ticket !== undefined && confirmation === undefined) {
    setTicket(undefined);
    setNotice('changed');
  }

  const reset = useCallback(() => {
    attempt.current++;
    setIncluded(!windows);
    setChosen(undefined);
    setTicket(undefined);
    setNotice(undefined);
    setBusy(false);
  }, [windows]);

  const choose = (include: boolean): void => {
    if (!windows) return setIncluded(include);
    if (!include) return reset();
    if (page.kind !== 'web' || busy) return;
    if (confirmation === undefined && page.selection !== undefined) {
      setChosen({ ...page.selection, tabId: page.tabId });
      setNotice(undefined);
      return;
    }
    const current = ++attempt.current;
    const { url, tabId } = page;
    setBusy(true);
    setNotice(undefined);
    void prepare({
      url,
      tabId,
      ...(confirmation === undefined ? {} : { ticket: confirmation.ticket }),
    }).then((status) => {
      if (current !== attempt.current) return;
      setBusy(false);
      setTicket(undefined);
      if (!matches(latest.current, { tabId, url })) {
        setNotice('changed');
      } else if (status?.state === 'confirm') {
        setTicket({ tabId, url, ticket: status.ticket });
        setNotice('confirm');
      } else if (status?.state === 'attached' && status.selection.url === url) {
        remember(tabId, status.selection);
        setChosen({ ...status.selection, tabId });
      } else {
        setNotice('unavailable');
      }
    });
  };

  const attached = verified ? chosen : undefined;
  return {
    includePage: windows ? attached !== undefined : included,
    selection:
      attached === undefined ? undefined : { document: attached.document, url: attached.url },
    choose,
    reset,
    busy,
    confirmation: confirmation !== undefined,
    notice,
  };
}
