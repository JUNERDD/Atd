import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { samePageSelection, type PageSelection } from '../messages/page-selection.ts';
import { usePlatformPolicy } from '../pages/use-platform-policy.ts';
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

/** Attaches one explicitly chosen document in explicit mode; otherwise keeps the page chip included. */
export function usePageAttachment(
  page: ActivePage,
  authorization: string | undefined,
  prepare: PanelChannel['preparePage'],
  remember: (tabId: number, selection: PageSelection) => void,
) {
  const { explicitPageAttachment: explicit } = usePlatformPolicy();
  const [included, setIncluded] = useState(!explicit);
  const [chosen, setChosen] = useState<(PageSelection & Website) | undefined>();
  const [ticket, setTicket] = useState<Ticket>();
  const [notice, setNotice] = useState<AttachmentNotice>();
  const [busy, setBusy] = useState(false);
  const latest = useRef({ page, authorization });
  const attempt = useRef(0);
  const [generation, setGeneration] = useState(authorization);
  if (explicit && generation !== authorization) {
    setGeneration(authorization);
    setChosen(undefined);
    setTicket(undefined);
    setNotice(undefined);
    setBusy(false);
  }
  useLayoutEffect(() => {
    if (latest.current.authorization !== authorization) attempt.current++;
    latest.current = { page, authorization };
  }, [page, authorization]);

  const verified =
    chosen !== undefined &&
    generation === authorization &&
    authorization !== undefined &&
    matches(page, chosen) &&
    page.kind === 'web' &&
    samePageSelection(page.selection, chosen);
  const confirmation =
    ticket !== undefined && generation === authorization && matches(page, ticket)
      ? ticket
      : undefined;
  if (generation === authorization && chosen !== undefined && !verified) {
    setChosen(undefined);
    setNotice('changed');
  }
  if (generation === authorization && ticket !== undefined && confirmation === undefined) {
    setTicket(undefined);
    setNotice('changed');
  }

  const reset = useCallback(() => {
    attempt.current++;
    setIncluded(!explicit);
    setChosen(undefined);
    setTicket(undefined);
    setNotice(undefined);
    setBusy(false);
  }, [explicit]);

  const choose = (include: boolean): void => {
    if (!explicit) return setIncluded(include);
    if (!include) return reset();
    if (page.kind !== 'web' || authorization === undefined || busy) return;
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
      pageAuthorization: authorization,
      ...(confirmation === undefined ? {} : { ticket: confirmation.ticket }),
    }).then((status) => {
      if (current !== attempt.current || latest.current.authorization !== authorization) return;
      setBusy(false);
      setTicket(undefined);
      if (!matches(latest.current.page, { tabId, url })) {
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
    includePage: explicit ? attached !== undefined : included,
    selection:
      attached === undefined ? undefined : { document: attached.document, url: attached.url },
    choose,
    reset,
    busy,
    confirmation: confirmation !== undefined,
    notice,
  };
}
