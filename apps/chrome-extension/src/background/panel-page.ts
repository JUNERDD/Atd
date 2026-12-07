import type { PanelMessage } from '../messages/panel.ts';
import type { ContentInjector } from './inject.ts';
import type { Store } from './store.ts';
import type { PanelReply } from './surfaces.ts';

type Prepare = Extract<PanelMessage, { type: 'page.prepare' }>;
const CONFIRM_MS = 30_000;

interface Candidate {
  ticket: string;
  tabId: number;
  url: string;
  documentId: string;
  generation: number;
  expiresAt: number;
}

/** Confirms a page that did not already have a document identity in the panel. */
export class PanelPagePreparation {
  private candidate: Candidate | undefined;
  private revision = 0;

  private readonly store: Store;
  private readonly injector: ContentInjector;

  constructor(store: Store, injector: ContentInjector) {
    this.store = store;
    this.injector = injector;
  }

  async selectedDocument(
    tabId: number,
    url: string,
    authorization: string,
  ): Promise<string | undefined> {
    const authorized = () => this.store.pageAuthorization() === authorization;
    if (!authorized()) return;
    return (
      this.injector.readyDocument(tabId) ?? this.injector.activeDocument(tabId, url, authorized)
    );
  }

  documentMatches(tabId: number, documentId: string): boolean {
    const current = this.injector.readyDocument(tabId);
    return current === undefined || current === documentId;
  }

  async prepare(intent: Prepare, reply: PanelReply): Promise<void> {
    const { requestId, tabId, url, ticket, pageAuthorization } = intent;
    const unavailable = () => {
      reply({ type: 'page.preparation', requestId, state: 'unavailable' });
    };
    if (pageAuthorization === undefined || this.store.pageAuthorization() !== pageAuthorization)
      return unavailable();
    const revision = ++this.revision;
    const generation = this.store.state.authorizationGeneration;
    const authorized = () => {
      const state = this.store.state;
      return (
        this.revision === revision &&
        state.authorizationGeneration === generation &&
        state.connection === 'ready' &&
        state.pairing.state === 'paired'
      );
    };
    const previous = this.candidate;
    this.candidate = undefined;

    if (ticket !== undefined) {
      if (
        !authorized() ||
        previous?.ticket !== ticket ||
        previous.tabId !== tabId ||
        previous.url !== url ||
        previous.generation !== generation ||
        Date.now() >= previous.expiresAt
      )
        return unavailable();

      const confirmed = () => authorized() && Date.now() < previous.expiresAt;
      const selection = await this.injector.prepareDocument(
        tabId,
        url,
        previous.documentId,
        confirmed,
      );
      if (selection === undefined || !confirmed()) return unavailable();
      reply({ type: 'page.preparation', requestId, state: 'attached', selection });
      return;
    }

    // An uninitialized tab has no identity to inherit. Show the current document for explicit
    // confirmation before injecting anything into it or giving it to an Ask.
    const documentId = await this.injector.activeDocument(tabId, url, authorized);
    if (documentId === undefined || !authorized()) return unavailable();
    const candidate = {
      ticket: crypto.randomUUID(),
      tabId,
      url,
      documentId,
      generation,
      expiresAt: Date.now() + CONFIRM_MS,
    };
    if (reply({ type: 'page.preparation', requestId, state: 'confirm', ticket: candidate.ticket }))
      this.candidate = candidate;
  }
}
