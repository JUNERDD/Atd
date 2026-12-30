import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  TELEMETRY_METRICS,
  TELEMETRY_TIME_BUCKETS,
} from '../../../packages/agent-contracts/src/telemetry-metrics.ts';
import boards from '../dashboards.json' with { type: 'json' };

const routes = ['/overview', '/activation', '/ai', '/features', '/stability', '/feedback'];
const keys = Object.entries(TELEMETRY_METRICS).flatMap(([metric, spec]) =>
  spec.buckets.map((bucket) => metric + '/' + bucket),
);

// Probe each legal bucket in isolation on both sides of the weekly boundary. This preserves
// the SQL's CASE labels, filters and rollups without shipping a SQL parser or database to the UI.
function probe(db, panel) {
  const sql = panel.sql
    .replace('events.analyticsEngine.atd_telemetry_v1', 'ingest')
    .replace("toStartOfInterval(timestamp, INTERVAL '1' DAY)", 'timestamp')
    .replaceAll(/INTERVAL '(\d+)' DAY/g, '$1');
  const statement = db.prepare(`WITH ingest AS (
    SELECT -1 AS timestamp, $metric AS blob2, $bucket AS blob3, 2 AS double1, 1 AS double2
    UNION ALL SELECT -8, $metric, $bucket, 2, 1
  ) ${sql}`);
  const weekly = sql.includes('TODAY()');
  const daily = sql.includes('formatDateTime(');
  const trend = panel.type === '时间序列';
  const ratio = daily || panel.type === '百分比';
  const groups = new Map();
  const denominator = [];
  const metrics = new Set();
  for (const key of keys) {
    const [metric, bucket] = key.split('/');
    const row = statement.get({ metric, bucket });
    if (!row) continue;
    metrics.add(metric);
    if (ratio) {
      denominator.push(key);
      if (!(daily ? row.value : row.ratio)) continue;
    }
    const name = ratio
      ? panel.title.split(' · ')[0]
      : (row.label ?? row.metric ?? row.series ?? '次数');
    assert(name && name !== bucket && name !== metric, 'Missing localized label for ' + key);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(key);
  }
  assert(groups.size, 'No data groups found in ' + panel.title);
  const kind = weekly ? 'week' : ratio ? 'rate' : trend ? 'trend' : 'rank';
  const [metric] = metrics;
  const result = {
    kind,
    title: panel.title,
    groups: Array.from(groups, ([label, keys]) => ({ label, keys })),
  };
  if (ratio) {
    result.title = result.groups[0].label;
    result.denominator = denominator;
  }
  if (kind === 'rank' && metrics.size === 1) result.metric = metric;
  return result;
}

const combinedTitles = {
  panel_opened: '快捷面板入口',
  task_trigger: '任务触发方式',
  active_day: '距授权日的活跃分布',
  tool_family: '调用的工具类型',
  automation_result: '自动化运行结果',
  file_search: '文件搜索结果',
  capture_session: '截屏与录屏类型和结果',
  capability_result: '能力请求结果',
  task_failure: '任务失败原因',
};

function sectionPanels(db, panels) {
  const combined = [];
  for (const panel of panels) {
    const next = probe(db, panel);
    if (next.kind === 'rate' && panel.type !== '百分比') {
      // The paired native daily chart limits days. Use the same formula for every day instead.
      assert.deepEqual(combined.at(-1), next);
      continue;
    }
    const existing = combined.find((p) =>
      next.kind === 'week' ? p.kind === 'week' : next.metric && p.metric === next.metric,
    );
    if (existing) {
      existing.groups.push(...next.groups);
      existing.title =
        next.kind === 'week'
          ? '七日环比'
          : (combinedTitles[next.metric] ?? existing.title.split(' · ')[0]);
    } else combined.push(next);
  }
  for (const p of combined) {
    assert.equal(new Set(p.groups.map((g) => g.label)).size, p.groups.length, p.title);
    if (p.metric && TELEMETRY_METRICS[p.metric].buckets === TELEMETRY_TIME_BUCKETS) {
      assert.deepEqual(
        p.groups.flatMap((g) => g.keys),
        TELEMETRY_TIME_BUCKETS.map((b) => p.metric + '/' + b),
      );
      p.kind = 'duration';
    }
  }
  return combined;
}

export function catalog() {
  assert.equal(boards.length, routes.length);
  const db = new DatabaseSync(':memory:');
  db.aggregate('SUMIf', {
    start: 0,
    step: (total, value, condition) => total + (condition ? value : 0),
  });
  db.function('TODAY', () => 0);
  db.function('formatDateTime', (ts, format) => format + ts);
  try {
    const pages = boards.map((board, i) => ({
      route: routes[i],
      name: board.name.replace(/^Atd · \d+ /, ''),
      sections: board.sections.map(({ title, panels }) => ({
        title,
        panels: sectionPanels(db, panels),
      })),
    }));
    const charts = pages.flatMap((p) => p.sections.flatMap((s) => s.panels));
    const covered = charts
      .filter((p) => p.kind !== 'week')
      .flatMap((p) => p.groups.flatMap((g) => g.keys));
    assert.deepEqual(
      new Set(covered),
      new Set(keys),
      'Dashboard coverage differs from the input catalog',
    );
    return pages;
  } finally {
    db.close();
  }
}
