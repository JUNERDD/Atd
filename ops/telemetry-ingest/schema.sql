-- Only per-day, per-shard counters are projected here. No report identifiers.
CREATE TABLE IF NOT EXISTS totals (
 day TEXT NOT NULL,
 shard INTEGER NOT NULL CHECK(shard BETWEEN 0 AND 63),
 metric TEXT NOT NULL,
 bucket TEXT NOT NULL,
 n INTEGER NOT NULL CHECK(n > 0),
 PRIMARY KEY(day, shard, metric, bucket)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS health (
 day TEXT NOT NULL,
 shard INTEGER NOT NULL CHECK(shard BETWEEN 0 AND 63),
 accepted INTEGER NOT NULL,
 duplicates INTEGER NOT NULL,
 legacy INTEGER NOT NULL,
 PRIMARY KEY(day, shard)
) WITHOUT ROWID;
