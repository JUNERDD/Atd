import type { CaptureSelection, ConnId } from '../../channel/protocol.ts';
import type { BackgroundDiagReporter } from '../../diagnostics/recorder.ts';
import { summarizeError } from '../../diagnostics/sanitize.ts';
import type { SendFrame } from '../native.ts';
import { CdpConnection } from './connection.ts';
import type { Debuggee } from './debuggee.ts';
import { SelectedCapture } from './selected-capture.ts';
import { CDP_ERROR, type CdpOutbound, type CdpParams } from './messages.ts';

/**
 * Chrome caps one message to the native host at 64 MiB of UTF-8 and drops the whole port past it.
 * The `cdp` frame escapes the CDP text's quotes and backslashes, which at most doubles its size,
 * so a message's text is held under 30 MiB of UTF-8.
 */
const SETTLED_CAPTURE_HISTORY = 128;
const CAPTURE_RECEIPTS_KEY = 'atd.selected-capture-receipts-v5';
const MAX_CDP_BYTES = 30 * 1024 * 1024;

type CaptureReceipt = { conn: string; proof: string };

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
  private readonly settledCaptures = new Map<string, CaptureReceipt>();
  private receiptWrites: Promise<void> = Promise.resolve();
  private settling: Promise<void> = Promise.resolve();

  constructor(private readonly deps: TranslatorDeps) {}

  open(conn: ConnId, selection?: CaptureSelection): void {
    const key = connKey(conn);
    if (this.captures.has(key) || this.settledCaptures.has(key)) return;
    this.close(conn);
    if (selection !== undefined) {
      if ([...this.captures.values()].some((capture) => capture.pending())) {
        this.refuseCapture(conn, selection.proof);
        return;
      }
      for (const capture of this.captures.values()) capture.close();

      this.captures.set(
        key,
        new SelectedCapture(
          selection,
          this.deps,
          (message) => {
            const msg = fitted(message, this.deps.onDiagnostic);
            if (msg !== undefined) this.deps.send({ t: 'cdp', conn, msg });
          },
          () => this.finishCapture(conn, selection.proof),
        ),
      );
      return;
    }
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

  close(conn: ConnId): void {
    const key = connKey(conn);
    this.connections.get(key)?.connection.close();
    this.connections.delete(key);
    const capture = this.captures.get(key);
    const settled = this.settledCaptures.get(key);
    if (capture !== undefined) capture.close();
    else if (settled !== undefined) this.emitReceipt(settled);
    this.settle();
  }

  refuseCapture(conn: ConnId, proof: string): void {
    if (this.captures.has(connKey(conn))) return;
    this.finishCapture(conn, proof);
  }

  private finishCapture(conn: ConnId, proof: string): void {
    const key = connKey(conn);
    this.captures.delete(key);
    if (!isCaptureNonce(conn) || !isCaptureNonce(proof)) return;
    const receipt = this.settledCaptures.get(key) ?? { conn, proof };
    this.settledCaptures.set(key, receipt);
    if (this.settledCaptures.size > SETTLED_CAPTURE_HISTORY) {
      const oldest = this.settledCaptures.keys().next().value;
      if (oldest !== undefined) this.settledCaptures.delete(oldest);
    }
    // The terminal proof can only release this one already admitted operation. Session storage
    // keeps completed proofs through extension worker restarts and clears when the browser exits.
    this.receiptWrites = this.receiptWrites
      .then(async () => {
        const receipts = await this.receipts();
        await chrome.storage.session.set({ [CAPTURE_RECEIPTS_KEY]: receipts });
      })
      .catch(() => {});
    this.emitReceipt(receipt);
    this.settle();
  }

  async replayCaptureReceipts(): Promise<void> {
    for (const receipt of await this.receipts()) this.emitReceipt(receipt);
  }

  private emitReceipt(receipt: CaptureReceipt): void {
    this.deps.send({ t: 'cdp.settled', ...receipt });
  }

  private async receipts(): Promise<CaptureReceipt[]> {
    let stored: CaptureReceipt[] = [];
    try {
      const saved: unknown = (await chrome.storage.session.get(CAPTURE_RECEIPTS_KEY))[
        CAPTURE_RECEIPTS_KEY
      ];
      if (Array.isArray(saved))
        stored = saved.slice(-SETTLED_CAPTURE_HISTORY).filter(isCaptureReceipt);
    } catch {
      // Memory can still provide the proof while this worker lives.
    }
    const unique = new Map(
      [...stored, ...this.settledCaptures.values()].map((receipt) => [receipt.conn, receipt]),
    );
    return [...unique.values()].slice(-SETTLED_CAPTURE_HISTORY);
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

function isCaptureNonce(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
}

function isCaptureReceipt(value: unknown): value is CaptureReceipt {
  return (
    typeof value === 'object' &&
    value !== null &&
    isCaptureNonce(Reflect.get(value, 'conn')) &&
    isCaptureNonce(Reflect.get(value, 'proof'))
  );
}
