import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';

export const PageSelectionSchema = Type.Object({
  url: Type.String({ minLength: 1, maxLength: 100_000 }),
  document: Type.String({ pattern: '^[0-9a-f-]{36}$' }),
});
export type PageSelection = Static<typeof PageSelectionSchema>;

export interface SelectedPage extends PageSelection {
  title: string;
  visible?: boolean;
}

/** A fixed isolated-world probe of the current top-level document. Missing content fails closed. */
export async function selectedPage(
  tabId: number,
  documentId?: string,
): Promise<SelectedPage | undefined> {
  try {
    const reply: unknown = await chrome.tabs.sendMessage(
      tabId,
      { type: 'atd.page-selection' },
      documentId === undefined ? { frameId: 0 } : { documentId },
    );
    if (!Value.Check(PageSelectionSchema, reply)) return;
    if (!URL.canParse(reply.url)) return;
    const url = new URL(reply.url);
    if (
      (url.protocol !== 'http:' && url.protocol !== 'https:') ||
      url.username !== '' ||
      url.password !== ''
    )
      return;
    const title: unknown = Reflect.get(reply, 'title');
    return {
      url: reply.url,
      document: reply.document,
      title: typeof title === 'string' ? title : '',
      visible: Reflect.get(reply, 'visible') === true,
    };
  } catch {
    return;
  }
}

export function samePageSelection(
  actual: PageSelection | undefined,
  expected: PageSelection,
): boolean {
  return actual?.url === expected.url && actual?.document === expected.document;
}
