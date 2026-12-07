import type { ConnId } from '../../channel/protocol.ts';
import type { SendFrame } from '../native.ts';

const MAX_HISTORY = 128;
const KEY = 'atd.selected-capture-admissions-v8';
const LEGACY_KEY = 'atd.selected-capture-receipts-v5';

interface Receipt {
  conn: string;
  proof: string;
  status: 'reserved' | 'settling' | 'settled';
}

export function isCaptureNonce(value: unknown): value is string {
  return typeof value === 'string' && value.length === 64 && /^[a-f0-9]+$/u.test(value);
}

/** Reserve an ID before Chrome can receive a command. A worker crash leaves a reservation
 * unconfirmed, so it cannot execute the same request or manufacture a settlement on restart. */
export class CaptureReceipts {
  private readonly history = new Map<string, Receipt>();
  private state: 'restoring' | 'ready' | 'unavailable' = 'restoring';
  private writes = Promise.resolve(true);

  constructor(private readonly send: SendFrame) {}

  async restore(): Promise<void> {
    try {
      const current: unknown = (await chrome.storage.session.get(KEY))[KEY];
      const legacy = current === undefined;
      const stored: unknown = legacy
        ? (await chrome.storage.session.get(LEGACY_KEY))[LEGACY_KEY]
        : current;
      if (stored !== undefined) {
        if (!Array.isArray(stored) || stored.length > MAX_HISTORY) throw new Error();
        for (const record of stored) {
          const receipt = parseReceipt(record, legacy);
          if (receipt === undefined || this.history.has(receipt.conn)) throw new Error();
          this.history.set(receipt.conn, receipt);
        }
      }
      this.state = 'ready';
    } catch {
      this.history.clear();
      this.state = 'unavailable';
    }
  }

  available(): boolean {
    return this.state === 'ready';
  }

  known(conn: ConnId, proof: string): boolean {
    if (!isCaptureNonce(conn)) return true;
    const receipt = this.history.get(conn);
    if (receipt?.status === 'settled' && receipt.proof === proof) this.emit(receipt);
    return !this.available() || receipt !== undefined;
  }

  reserve(conn: string, proof: string): Promise<boolean> {
    if (!this.add({ conn, proof, status: 'reserved' })) return Promise.resolve(false);
    return this.persist();
  }

  refuse(conn: ConnId, proof: string): void {
    if (!isCaptureNonce(conn) || this.known(conn, proof)) return;
    const receipt: Receipt = { conn, proof, status: 'settling' };
    if (this.add(receipt)) this.persistSettlement(receipt);
  }

  finish(conn: ConnId, proof: string): void {
    if (!isCaptureNonce(conn)) return;
    const receipt = this.history.get(conn);
    if (receipt === undefined || receipt.proof !== proof || receipt.status !== 'reserved') return;
    receipt.status = 'settling';
    this.persistSettlement(receipt);
  }

  replay(conn?: ConnId): void {
    for (const receipt of this.history.values())
      if (receipt.status === 'settled' && (conn === undefined || conn === receipt.conn))
        this.emit(receipt);
  }

  private add(receipt: Receipt): boolean {
    if (
      this.state !== 'ready' ||
      !isCaptureNonce(receipt.conn) ||
      !isCaptureNonce(receipt.proof) ||
      this.history.has(receipt.conn)
    )
      return false;
    if (this.history.size >= MAX_HISTORY) {
      const oldest = [...this.history.values()].find((entry) => entry.status === 'settled');
      if (oldest === undefined) return false;
      this.history.delete(oldest.conn);
    }
    this.history.set(receipt.conn, receipt);
    return true;
  }

  private persistSettlement(receipt: Receipt): void {
    void this.persist().then((saved) => {
      if (!saved) return;
      receipt.status = 'settled';
      this.emit(receipt);
    });
  }

  private persist(): Promise<boolean> {
    // Snapshot now so finish() cannot modify a queued reservation write.
    const records = [...this.history.values()].map(({ conn, proof, status }) => ({
      conn,
      proof,
      settled: status !== 'reserved',
    }));
    this.writes = this.writes.then(async () => {
      if (this.state !== 'ready') return false;
      try {
        await chrome.storage.session.set({ [KEY]: records });
        return true;
      } catch {
        this.state = 'unavailable';
        return false;
      }
    });
    return this.writes;
  }

  private emit(receipt: Receipt): void {
    if (this.available() && receipt.status === 'settled')
      this.send({ t: 'cdp.settled', conn: receipt.conn, proof: receipt.proof });
  }
}

function parseReceipt(value: unknown, legacy: boolean): Receipt | undefined {
  if (typeof value !== 'object' || value === null) return;
  const conn: unknown = Reflect.get(value, 'conn');
  const proof: unknown = Reflect.get(value, 'proof');
  const settled: unknown = Reflect.get(value, 'settled');
  if (
    isCaptureNonce(conn) &&
    isCaptureNonce(proof) &&
    ((legacy && settled === undefined) || typeof settled === 'boolean')
  )
    return { conn, proof, status: settled === false ? 'reserved' : 'settled' };
}
