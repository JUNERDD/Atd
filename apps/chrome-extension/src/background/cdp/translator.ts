import type { CaptureSelection, ConnId } from '../../channel/protocol.ts';
import type { BackgroundDiagReporter } from '../../diagnostics/recorder.ts';
import { summarizeError } from '../../diagnostics/sanitize.ts';
import type { SendFrame } from '../native.ts';
import type { SelectedAuthority } from '../windows-page-access.ts';
import { CaptureReceipts, isCaptureNonce } from './capture-receipts.ts';
import { CdpConnection } from './connection.ts';
import type { Debuggee } from './debuggee.ts';
import { SelectedCapture } from './selected-capture.ts';
import { CDP_ERROR, type CdpOutbound, type CdpParams } from './messages.ts';

/**
 * Chrome caps one message to the native host at 64 MiB of UTF-8 and drops the whole port past it.
 * The `cdp` frame escapes the CDP text's quotes and backslashes, which at most doubles its size,
 * so a message's text is held under 30 MiB of UTF-8.
 */
const MAX_CDP_BYTES = 30 * 1024 * 1024;

export interface TranslatorDeps {
  send: SendFrame;
  debuggee: Debuggee;
  /** Owned tabs of active runs (D9). */
  visibleTabs(): readonly number[];
  openTab(url: string): Promise<number>;
  closeTab(tabId: number): Promise<void>;
  version(): Promise<string>;
  onDiagnostic?: BackgroundDiagReporter;
}

/**
 * The CDP translator (D8): one emulated browser endpoint per worker connection the shell opens
 * (`cdp.open` / `cdp` / `cdp.close`), all sharing the extension's debugger attachments. The
 * debugger is attached to a tab only while some connection uses it and the tab is owned by an
 * active run; every change of either detaches what nobody uses (`settle`).
 */
export class CdpTranslator {
  private readonly connections = new Map<string, { conn: ConnId; connection: CdpConnection }>();
  private readonly captures = new Map<string, SelectedCapture>();
  private readonly receipts: CaptureReceipts;
  private settling: Promise<void> = Promise.resolve();

  private readonly deps: TranslatorDeps;

  constructor(deps: TranslatorDeps) {
    this.deps = deps;
    this.receipts = new CaptureReceipts(deps.send);
  }

  open(conn: ConnId): void {
    const key = connKey(conn);
    this.close(conn);
    const connection = new CdpConnection({
      debuggee: this.deps.debuggee,
      visibleTabs: () => this.deps.visibleTabs(),
      openTab: (url) => this.deps.openTab(url),
      closeTab: (tabId) => this.deps.closeTab(tabId),
      version: () => this.deps.version(),
      emit: (message) => {
        const msg = fitted(message, this.deps.onDiagnostic);
        if (msg !== undefined) this.deps.send({ t: 'cdp', conn, msg });
      },
      changed: () => this.settle(),
      ...(this.deps.onDiagnostic === undefined ? {} : { onDiagnostic: this.deps.onDiagnostic }),
    });
    this.connections.set(key, { conn, connection });
  }

  openSelected(conn: ConnId, selection: CaptureSelection, authority: SelectedAuthority): void {
    if (!isCaptureNonce(conn) || !isCaptureNonce(selection.proof)) return;
    const key = connKey(conn);
    if (this.captures.has(key) || this.receipts.known(conn, selection.proof)) return;
    if ([...this.captures.values()].some((capture) => capture.pending())) {
      this.refuseCapture(conn, selection.proof);
      return;
    }
    for (const capture of this.captures.values()) capture.close();
    const admitted = this.receipts
      .reserve(conn, selection.proof)
      .then(async (saved) => saved && (await authority.current()));
    const capture = new SelectedCapture(
      selection,
      this.deps,
      { ...authority, live: () => this.receipts.available() && authority.live() },
      (message) => {
        const msg = fitted(message, this.deps.onDiagnostic);
        if (msg !== undefined) this.deps.send({ t: 'cdp', conn, msg });
      },
      () => {
        this.captures.delete(key);
        this.receipts.finish(conn, selection.proof);
        this.settle();
      },
      admitted,
    );
    this.captures.set(key, capture);
    void admitted.then((allowed) => {
      if (!allowed) capture.close();
    });
  }

  close(conn: ConnId): void {
    const key = connKey(conn);
    this.connections.get(key)?.connection.close();
    this.connections.delete(key);
    const capture = this.captures.get(key);
    if (capture !== undefined) capture.close();
    else this.receipts.replay(conn);
    this.settle();
  }

  refuseCapture(conn: ConnId, proof: string): void {
    if (!this.captures.has(connKey(conn))) this.receipts.refuse(conn, proof);
  }

  restoreCaptureReceipts(): Promise<void> {
    return this.receipts.restore();
  }

  replayCaptureReceipts(): void {
    this.receipts.replay();
  }

  withdrawSelected(tabId: number): void {
    for (const capture of this.captures.values()) capture.withdraw(tabId);
  }

  message(conn: ConnId, text: string): void {
    const key = connKey(conn);
    const capture = this.captures.get(key);
    if (capture !== undefined) {
      void capture.handle(text).finally(() => this.settle());
      return;
    }
    const entry = this.connections.get(key);
    if (entry === undefined) {
      console.info('[atd] dropped a CDP message for a connection that is not open');
      return;
    }
    void entry.connection.handle(text);
  }

  /** The channel closed: the shell's worker sockets went with it. */
  closeAll(): void {
    for (const { connection } of this.connections.values()) connection.close();
    this.connections.clear();
    for (const capture of this.captures.values()) capture.close();
    this.settle();
  }

  /**
   * Which tabs are visible changed (a tab was handed, opened or released, a run ended) or a
   * visible tab lost its attachment: every connection catches up, then unused attachments go.
   */
  visibilityChanged(): void {
    for (const capture of this.captures.values()) capture.reconcile();
    const all = [...this.connections.values()].map(({ connection }) => connection.reconcile());
    void Promise.all(all).then(() => this.settle());
  }

  debuggerEvent(tabId: number, child: string | undefined, method: string, params: CdpParams): void {
    for (const capture of this.captures.values()) capture.frameEvent(tabId, method);
    for (const { connection } of this.connections.values())
      connection.event(tabId, child, method, params);
  }

  /** Chrome ended the tab's attachment: every connection sees the target detach. */
  debuggerDetached(tabId: number): void {
    for (const capture of this.captures.values()) capture.withdraw(tabId);
    for (const { connection } of this.connections.values()) connection.withdraw(tabId);
  }

  /** Detaches every tab no connection uses (serialized, so attach and detach never interleave). */
  private settle(): void {
    this.settling = this.settling
      .then(async () => {
        const used = new Set(
          [...this.connections.values()].flatMap(({ connection }) => connection.usedTabs()),
        );
        for (const capture of this.captures.values()) {
          const tab = capture.usedTab();
          if (tab !== undefined) used.add(tab);
        }
        const unused = this.deps.debuggee.attachedTabs().filter((tabId) => !used.has(tabId));
        await Promise.all(unused.map((tabId) => this.deps.debuggee.detach(tabId)));
      })
      .catch((error: unknown) => {
        console.warn('[atd] could not release debugger attachments', error);
        this.deps.onDiagnostic?.({
          level: 'warn',
          cat: 'cdp',
          code: 'detach_failed',
          msg: summarizeError(error, 'Could not release debugger attachments'),
        });
      });
  }
}

/**
 * The message as CDP text. A response too large for the channel becomes an error in its place;
 * an event that large (a page logging megabytes) is dropped.
 */
function fitted(message: CdpOutbound, onDiagnostic?: BackgroundDiagReporter): string | undefined {
  const text = JSON.stringify(message);
  if (fitsBytes(text, MAX_CDP_BYTES)) return text;
  const cdpSession = message.sessionId;
  if (!('id' in message)) {
    console.info('[atd] dropped a CDP event too large for the channel');
    onDiagnostic?.({
      level: 'warn',
      cat: 'cdp',
      code: 'cdp_message_too_large',
      ...(cdpSession === undefined ? {} : { cdpSession }),
      msg: `Dropped CDP event "${message.method}" exceeding 30 MiB limit`,
    });
    return undefined;
  }
  onDiagnostic?.({
    level: 'warn',
    cat: 'cdp',
    code: 'cdp_message_too_large',
    ...(cdpSession === undefined ? {} : { cdpSession }),
    msg: 'Replaced CDP response exceeding 30 MiB limit with error',
  });
  const error = {
    code: CDP_ERROR.server,
    message: 'The response is too large for Atd for Chrome.',
  };
  return JSON.stringify({
    id: message.id,
    ...(message.sessionId === undefined ? {} : { sessionId: message.sessionId }),
    error,
  });
}

/**
 * Whether `text` is at most `max` bytes as UTF-8. Each UTF-16 unit takes one to three bytes (a
 * surrogate pair four, two per unit), so most texts are decided by their length alone; the rest
 * are counted, stopping once over. JSON text has no lone surrogates, which this would count as
 * two bytes instead of the three of U+FFFD.
 */
function fitsBytes(text: string, max: number): boolean {
  if (text.length * 3 <= max) return true;
  if (text.length > max) return false;
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    bytes += code < 0x80 ? 1 : code < 0x800 || (code >= 0xd800 && code <= 0xdfff) ? 2 : 3;
    if (bytes > max) return false;
  }
  return true;
}

/** A map key per connection id; a string and a number with the same digits stay distinct. */
function connKey(conn: ConnId): string {
  return `${typeof conn}:${conn}`;
}
