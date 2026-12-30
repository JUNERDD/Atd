const DAY = 86_400_000;
export const isoDay = (time = Date.now()) => new Date(time).toISOString().slice(0, 10);
export const shift = (day, n) => isoDay(Date.parse(day) + n * DAY);
export const span = (from, to) => (Date.parse(to) - Date.parse(from)) / DAY + 1;

export function validDay(day) {
  return (
    typeof day === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    day === isoDay(day)
  );
}
export function validRange({ from, to }, today = isoDay()) {
  return (
    validDay(from) &&
    validDay(to) &&
    from >= shift(today, -179) &&
    to <= today &&
    from <= to &&
    span(from, to) <= 90
  );
}

export function allKeys(pages) {
  return new Set(
    pages.flatMap((p) =>
      p.sections.flatMap((s) =>
        s.panels.flatMap((c) => c.denominator ?? c.groups.flatMap((g) => g.keys)),
      ),
    ),
  );
}

function check(condition) {
  if (!condition) throw new Error('Invalid daily summary');
}

function count(cell, keys) {
  let total = 0;
  for (const key of keys) total += cell.get(key) ?? 0;
  return total || null;
}

// Each period owns actual observed days. An absent bucket/day is not a measured zero.
// A rate can be zero only when its denominator was observed.
function interval(start, n, index, receipts) {
  const dates = Array.from({ length: n }, (_, i) => shift(start, i));
  const totals = new Map();
  const days = dates.map((day) => {
    const values = index.get(day) ?? new Map();
    for (const [key, value] of values) totals.set(key, (totals.get(key) ?? 0) + value);
    return { day, values, health: receipts.get(day) };
  });
  const health = days.filter((d) => d.health);
  const sumField = (key) =>
    health.length ? health.reduce((acc, d) => acc + d.health[key], 0) : null;
  return {
    from: start,
    to: dates.at(-1),
    days,
    totals,
    coverage: days.filter((d) => d.values.size).length,
    receipts: health.length,
    accepted: sumField('accepted'),
    duplicates: sumField('duplicates'),
    legacy: sumField('legacy'),
  };
}

export function readSummary(payload, range, keys) {
  const { from, to, asOf, rows, health } = payload;
  check(
    from === range.from &&
      to === range.to &&
      typeof asOf === 'string' &&
      Number.isFinite(Date.parse(asOf)),
  );
  const n = span(from, to);
  const begin = shift(to, -Math.max(2 * n - 1, 14));
  const allowedDay = (day) => validDay(day) && day >= begin && day <= to;
  const maxDays = span(begin, to);
  check(
    Array.isArray(rows) &&
      rows.length <= maxDays * keys.size &&
      Array.isArray(health) &&
      health.length <= maxDays,
  );
  const index = new Map();
  const receipts = new Map();
  for (const { day, metric, bucket, count } of rows) {
    const key = metric + '/' + bucket;
    check(
      allowedDay(day) && typeof metric === 'string' && typeof bucket === 'string' && keys.has(key),
    );
    check(Number.isSafeInteger(count) && count > 0);
    if (!index.has(day)) index.set(day, new Map());
    check(!index.get(day).has(key));
    index.get(day).set(key, count);
  }
  for (const { day, accepted, duplicates, legacy } of health) {
    check(allowedDay(day) && !receipts.has(day));
    check([accepted, duplicates, legacy].every((v) => Number.isSafeInteger(v) && v >= 0));
    receipts.set(day, { accepted, duplicates, legacy });
  }
  return {
    asOf: new Date(asOf).toISOString(),
    now: interval(from, n, index, receipts),
    prior: interval(shift(from, -n), n, index, receipts),
    week: interval(shift(to, -7), 7, index, receipts),
    lastWeek: interval(shift(to, -14), 7, index, receipts),
  };
}

function value(cells, group, panel) {
  const total = count(cells, group.keys);
  if (!panel.denominator) return total;
  const base = count(cells, panel.denominator);
  return base ? (100 * (total ?? 0)) / base : null;
}

export function compare(panel, data) {
  const now = panel.kind === 'week' ? data.week : data.now;
  const prior = panel.kind === 'week' ? data.lastWeek : data.prior;
  return panel.groups.map((group) => ({
    label: group.label,
    current: value(now.totals, group, panel),
    previous: value(prior.totals, group, panel),
    ...(panel.kind === 'trend' || panel.kind === 'rate'
      ? {
          daily: now.days.map((d) => value(d.values, group, panel)),
          baseline: prior.days.map((d) => value(d.values, group, panel)),
        }
      : {}),
  }));
}

export function change(current, previous, rate = false) {
  if (current === null || previous === null) return null;
  if (rate) return current - previous;
  return previous > 0 ? 100 * (current / previous - 1) : null;
}

// Nearest-rank quantiles over the complete ordered histogram. Never invent a point estimate.
export function quantile(rows, p, field = 'current') {
  const total = rows.reduce((sum, row) => sum + (row[field] ?? 0), 0);
  if (!total) return null;
  let wanted = Math.ceil((total * p) / 100);
  for (const row of rows) {
    wanted -= row[field] ?? 0;
    if (wanted <= 0) return row.label;
  }
  return null;
}

export function boardCsv(page, period) {
  // All data fields are validated day strings, closed contract tokens or integers.
  const keys = allKeys([page]);
  const lines = ['day,metric,bucket,count'];
  for (const day of period.days) {
    for (const key of keys) {
      const count = day.values.get(key);
      if (count) lines.push([day.day, ...key.split('/'), count].join(','));
    }
  }
  return lines.join('\r\n') + '\r\n';
}
