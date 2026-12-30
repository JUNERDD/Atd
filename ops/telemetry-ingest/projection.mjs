// @ts-check
/** @typedef {{ day:string, shard:number, accepted:number, duplicates:number, legacy:number }} Progress */
/** @typedef {{ metric:string, bucket:string, n:number }} Total */

// Absolute, monotone snapshots make both a lost D1 response and a replay after eviction harmless.
// A single bound JSON parameter keeps the widest catalog below the D1 variable limit.
const totals = `INSERT INTO totals(day,shard,metric,bucket,n)
  SELECT ?1, ?2, json_extract(value,'$.metric'), json_extract(value,'$.bucket'), json_extract(value,'$.n')
  FROM json_each(?3) WHERE 1
  ON CONFLICT(day,shard,metric,bucket) DO UPDATE SET n=excluded.n WHERE excluded.n>totals.n`;
const progress = `INSERT INTO health(day,shard,accepted,duplicates,legacy) VALUES (?,?,?,?,?)
  ON CONFLICT(day,shard) DO UPDATE SET
    accepted=max(health.accepted,excluded.accepted),
    duplicates=max(health.duplicates,excluded.duplicates),
    legacy=max(health.legacy,excluded.legacy)`;

/** @param {D1Database} db @param {Progress} row @param {Total[]} changes */
export async function publish(db, row, changes) {
  const { day, shard, accepted, duplicates, legacy } = row;
  const writes = [db.prepare(progress).bind(day, shard, accepted, duplicates, legacy)];
  if (changes.length) writes.push(db.prepare(totals).bind(day, shard, JSON.stringify(changes)));
  await db.batch(writes);
}

/** @param {D1Database} db */
export async function expire(db) {
  await db.batch([
    db.prepare("DELETE FROM totals WHERE day < date('now','-179 days')"),
    db.prepare("DELETE FROM health WHERE day < date('now','-179 days')"),
  ]);
}
