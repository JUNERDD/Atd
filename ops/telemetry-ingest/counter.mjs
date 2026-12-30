// @ts-check
import { isTelemetrySubmission } from '../../packages/agent-contracts/src/telemetry-metrics.ts';
import { publish } from './projection.mjs';

/** @typedef {import('../../packages/agent-contracts/src/telemetry-metrics.ts').TelemetrySubmission} Submission */
/** @typedef {import('./projection.mjs').Progress & { version:number, projected:number }} Pending */

const dayMs = 86400000;
const flushMs = 30000;

// The routing function must stay stable throughout the retry window. Two simultaneous
// requests for a report always meet at one object, even across regions and UTC midnight.
/** @param {Submission} row */
function slot(row) {
  return Number.parseInt(row.reportId.slice(0, 2), 16) % 64;
}

/** @param {DurableObjectNamespace} namespace @param {Submission|null} row */
export async function record(namespace, row) {
  const shard = row ? slot(row) : crypto.getRandomValues(new Uint8Array(1))[0] % 64;
  const object = namespace.get(namespace.idFromName('counts-' + shard));
  // No incoming request, headers, connection information or client-supplied shard goes to storage.
  const response = await object.fetch('https://internal/record', {
    method: 'POST',
    body: JSON.stringify({ shard, row }),
  });
  if (response.status !== 204) throw new Error('Counter unavailable');
}

export class TelemetryCounter {
  /** @param {DurableObjectState} state @param {{DB:D1Database}} env */
  constructor(state, env) {
    this.store = state.storage;
    this.sql = state.storage.sql;
    this.db = env.DB;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS receipts (id TEXT PRIMARY KEY, expires INTEGER NOT NULL) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS expiration ON receipts(expires);
      CREATE TABLE IF NOT EXISTS stats (day TEXT PRIMARY KEY, shard INTEGER NOT NULL,
        accepted INTEGER NOT NULL, duplicates INTEGER NOT NULL, legacy INTEGER NOT NULL,
        version INTEGER NOT NULL, projected INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS counts (day TEXT NOT NULL,metric TEXT NOT NULL,bucket TEXT NOT NULL,
        n INTEGER NOT NULL, version INTEGER NOT NULL, PRIMARY KEY(day,metric,bucket)) WITHOUT ROWID;
    `);
  }

  /** @param {Request} request */
  async fetch(request) {
    const { shard, row } = await request.json();
    if (
      !Number.isInteger(shard) ||
      shard < 0 ||
      shard >= 64 ||
      (row !== null && (!isTelemetrySubmission(row) || slot(row) !== shard))
    )
      return new Response(null, { status: 400 });
    const now = Date.now();
    const due = await this.store.getAlarm();
    // Schedule before committing. An extra wake-up is safe, an unprojected commit without an alarm isn't.
    if (due === null || due > now + flushMs) await this.store.setAlarm(now + flushMs);
    this.store.transactionSync(() => this.add(shard, row, now));
    await this.store.sync();
    return new Response(null, { status: 204 });
  }

  /** @param {number} shard @param {Submission|null} row @param {number} now */
  add(shard, row, now) {
    const today = Math.floor(now / dayMs);
    const day = new Date(now).toISOString().slice(0, 10);
    // Receipts never reference a category, counter, payload, user, or precise timestamp.
    const accepted = row
      ? this.sql
          .exec(
            `INSERT INTO receipts(id,expires) VALUES(?,?)
      ON CONFLICT(id) DO UPDATE SET expires=excluded.expires WHERE receipts.expires<=? RETURNING 1`,
            row.reportId,
            today + 8,
            today,
          )
          .toArray().length
      : 0;
    const { version } = this.sql
      .exec(
        `INSERT INTO stats(day,shard,accepted,duplicates,legacy,version)
      VALUES(?,?,?,?,?,1) ON CONFLICT(day) DO UPDATE SET
        accepted=accepted+excluded.accepted, duplicates=duplicates+excluded.duplicates,
        legacy=legacy+excluded.legacy,version=version+1 RETURNING version`,
        day,
        shard,
        accepted,
        row && !accepted ? 1 : 0,
        row ? 0 : 1,
      )
      .one();
    if (!accepted || !row) return;
    for (const [bucket, n] of Object.entries(row.counts)) {
      this.sql.exec(
        `INSERT INTO counts(day,metric,bucket,n,version) VALUES(?,?,?,?,?)
        ON CONFLICT(day,metric,bucket) DO UPDATE SET n=n+excluded.n, version=excluded.version`,
        day,
        row.metric,
        bucket,
        n,
        version,
      );
    }
  }

  async alarm() {
    const now = Date.now();
    const today = Math.floor(now / dayMs);
    // Also survive prolonged projection failures after platform retries are exhausted.
    await this.store.setAlarm(now + 60000);
    this.sql.exec(
      'DELETE FROM receipts WHERE id IN (SELECT id FROM receipts WHERE expires<=? LIMIT 5000)',
      today,
    );
    const cutoff = new Date((today - 1) * dayMs).toISOString().slice(0, 10);
    // A stalled projection must never extend the retention window or resurrect expired totals.
    const oldest = new Date((today - 179) * dayMs).toISOString().slice(0, 10);
    this.sql.exec(
      'DELETE FROM counts WHERE day IN (SELECT day FROM stats WHERE day<? AND (projected=version OR day<?))',
      cutoff,
      oldest,
    );
    this.sql.exec('DELETE FROM stats WHERE day<? AND (projected=version OR day<?)', cutoff, oldest);
    /** @type {SqlStorageCursor<Pending>} */
    const dirty = this.sql.exec('SELECT * FROM stats WHERE version>projected ORDER BY day LIMIT 4');
    for (const row of dirty.toArray()) {
      /** @type {SqlStorageCursor<import("./projection.mjs").Total>} */
      const changes = this.sql.exec(
        'SELECT metric,bucket,n FROM counts WHERE day=? AND version>?',
        row.day,
        row.projected,
      );
      await publish(this.db, row, changes.toArray());
      // New writes may have arrived while D1 was processing this version.
      this.sql.exec(
        'UPDATE stats SET projected=max(projected,?) WHERE day=?',
        row.version,
        row.day,
      );
    }
    const pending = this.sql
      .exec('SELECT 1 FROM stats WHERE version>projected LIMIT 1')
      .toArray().length;
    const expired = this.sql
      .exec('SELECT 1 FROM receipts WHERE expires<=? LIMIT 1', today)
      .toArray().length;
    if (pending || expired) await this.store.setAlarm(Date.now() + (expired ? 1000 : flushMs));
    else if (
      this.sql.exec('SELECT 1 FROM stats UNION ALL SELECT 1 FROM receipts LIMIT 1').toArray().length
    )
      await this.store.setAlarm((today + 1) * dayMs);
    else await this.store.deleteAlarm();
  }
}
