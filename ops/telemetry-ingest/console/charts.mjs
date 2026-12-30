import { line, scaleLinear, scalePoint, max } from 'd3';
import { change, compare, quantile } from './model.mjs';

const numbers = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
export const number = (n) => (n === null ? '—' : numbers.format(n));
export const escapeHtml = (text) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const value = (n, rate) => (n === null ? '—' : number(n) + (rate ? '%' : ''));
export const interval = (period) =>
  period.from === period.to ? period.from : period.from + ' 至 ' + period.to;

function delta(row, rate = false) {
  const n = change(row.current, row.previous, rate);
  const color = n > 0 ? 'up' : n < 0 ? 'down' : 'muted';
  const label = n === null ? '—' : (n > 0 ? '+' : '') + number(n) + (rate ? ' 个百分点' : '%');
  return `<span class="${color}">${label}</span>`;
}

function compareTable(rows, rate = false, week = false) {
  return `<div class="scroll"><table>
    <thead><tr><th scope="col">分组</th><th scope="col">${week ? '最近七日' : '本期'}</th>
    <th scope="col">${week ? '此前七日' : '上期'}</th><th scope="col">${week ? '周环比' : '变化'}</th></tr></thead>
    <tbody>${rows
      .map(
        (r) => `<tr><th scope="row">${escapeHtml(r.label)}</th>
    <td>${value(r.current, rate)}</td><td>${value(r.previous, rate)}</td><td>${delta(r, rate)}</td></tr>`,
      )
      .join('')}</tbody>
    </table></div>`;
}

function dailyTable(rows, data, rate) {
  const labels = rows.map((r) => `<th scope="col">${escapeHtml(r.label)}</th>`).join('');
  return `<details><summary>逐日明细</summary><div class="scroll daily"><table>
    <thead><tr><th scope="col">接收日</th>${labels}<th scope="col">上期日期</th>${labels}</tr></thead>
    <tbody>${data.now.days
      .map(
        ({ day }, i) => `<tr><th scope="row">${day}</th>
    ${rows.map((r) => `<td>${value(r.daily[i], rate)}</td>`).join('')}<td>${data.prior.days[i].day}</td>
    ${rows.map((r) => `<td>${value(r.baseline[i], rate)}</td>`).join('')}</tr>`,
      )
      .join('')}</tbody>
    </table></div></details>`;
}

function trend(rows, data, rate) {
  const dates = data.now.days.map((d) => d.day);
  const maximum = max(rows, (r) => max([...r.daily, ...r.baseline])) ?? 0;
  if (!maximum && !rate) return '';
  const x = scalePoint().domain(dates).range([54, 678]);
  const y = scaleLinear()
    .domain([0, rate ? 100 : Math.max(1, maximum)])
    .nice(4)
    .range([180, 10]);
  const path = line()
    .defined((n) => n !== null)
    .x((_, i) => x(dates[i]))
    .y(y);
  const grid = y
    .ticks(4)
    .filter((n) => rate || Number.isInteger(n))
    .map(
      (n) =>
        `<line x1="54" x2="678" y1="${y(n)}" y2="${y(n)}"/><text text-anchor="end" x="48" y="${y(n) + 4}">${value(n, rate)}</text>`,
    )
    .join('');
  const ticks = dates
    .filter((_, i) => i % Math.ceil(dates.length / 6) === 0)
    .map((day) => `<text x="${x(day)}" y="204" text-anchor="middle">${day.slice(5)}</text>`)
    .join('');
  const lines = ['baseline', 'daily']
    .map((field) =>
      rows
        .map((r, j) => {
          const values = r[field];
          const series = data[field === 'baseline' ? 'prior' : 'now'];
          const points = values
            .map((n, i) =>
              n === null
                ? ''
                : `<circle cx="${x(dates[i])}" cy="${y(n)}" r="${dates.length > 40 ? 1.9 : 3}"><title>${series.days[i].day} · ${escapeHtml(r.label)} · ${value(n, rate)}</title></circle>`,
            )
            .join('');
          return `<g class="line color-${j} ${field}"><path d="${path(values) ?? ''}"/>${points}</g>`;
        })
        .join(''),
    )
    .join('');
  const legend = rows
    .map((row, i) => `<span class="color-${i}">${escapeHtml(row.label)}</span>`)
    .join('');
  return `<div class="legend">${legend}</div><div class="scroll"><svg class="trend" aria-hidden="true" viewBox="0 0 710 216">
    <g class="axis">${grid}${ticks}</g>${lines}</svg></div>
    <p class="hint">实线为本期，虚线为上期同序日。缺少记录的日期留空。</p>`;
}

function distribution(rows, duration) {
  const peak = max(rows, (r) => Math.max(r.current ?? 0, r.previous ?? 0));
  if (!peak) return '';
  const bars = rows
    .map((row) => {
      const label = escapeHtml(row.label);
      const track = (n) =>
        n === null ? '' : `<rect y="0" width="${(100 * n) / peak}" height="6" rx="2"/>`;
      return `<tr><th scope="row">${label}</th><td class="bars"><svg aria-hidden="true" viewBox="0 0 100 15" preserveAspectRatio="none">
      ${track(row.current)}<g transform="translate(0 9)">${track(row.previous)}</g></svg></td>
      <td>${number(row.current)}</td><td>${number(row.previous)}</td><td>${delta(row)}</td></tr>`;
    })
    .join('');
  const table = `<div class="scroll"><table class="distribution">
    <thead><tr><th scope="col" colspan="2">${duration ? '耗时区间' : '分组'}</th>
    <th scope="col"><i class="current"></i>本期</th><th scope="col"><i class="prior"></i>上期</th><th scope="col">变化</th></tr></thead>
    <tbody>${bars}</tbody></table></div>`;
  if (!duration) return table;
  const cells = (field) =>
    [50, 90, 95, 99].map((p) => `<td>${escapeHtml(quantile(rows, p, field) ?? '—')}</td>`).join('');
  return (
    `<div class="scroll"><table class="quantiles"><thead><tr><th scope="col">分位</th><th>P50</th><th>P90</th><th>P95</th><th>P99</th></tr></thead>
    <tbody><tr><th scope="row">本期</th>${cells('current')}</tr><tr><th scope="row">上期</th>${cells('previous')}</tr></tbody></table></div>` +
    table
  );
}

function comparison(rows, data) {
  const note = `<p class="hint">${interval(data.week)} 对比 ${interval(data.lastWeek)}，不含截止日。两期均有正计数时计算变化。</p>`;
  return note + compareTable(rows, false, true);
}

export function chart(panel, data) {
  const rows = compare(panel, data);
  const rate = panel.kind === 'rate';
  const wide = ['trend', 'week', 'rate'].includes(panel.kind);
  const empty = rows.every((r) => r.current === null && r.previous === null);
  let body;
  if (panel.kind === 'week') {
    body = comparison(rows, data);
  } else if (empty) {
    body = '<p class="hint">两期均无可用记录</p>';
  } else if (wide) {
    const note = rate
      ? '<p class="hint">按时段内所有结束结果加权计算，分母包含失败和取消。逐日比率按当日计数计算。</p>'
      : '';
    body = note + trend(rows, data, rate) + compareTable(rows, rate) + dailyTable(rows, data, rate);
  } else {
    const ordered =
      panel.kind === 'duration' ||
      ['service_cpu', 'service_memory', 'active_day'].includes(panel.metric);
    if (!ordered) rows.sort((a, b) => (b.current ?? 0) - (a.current ?? 0));
    body = distribution(rows, panel.kind === 'duration');
  }
  return `<article class="card${wide ? ' wide' : ''}"><h3>${escapeHtml(panel.kind === 'week' ? '七日环比' : panel.title)}</h3>${body}</article>`;
}

export function highlights(page, data) {
  const panels = page.sections.flatMap((s) => s.panels);
  const week = panels.find((p) => p.kind === 'week');
  const rate = panels.find((p) => p.kind === 'rate');
  // Reuse the board's headline group definitions, but use the selected dates here.
  const items = compare({ groups: week.groups }, data).slice(0, rate ? 2 : 3);
  if (rate) items.push(...compare(rate, data));
  return `<div class="highlights">${items
    .map((r) => {
      const percent = r.label === rate?.title;
      return `<section class="card"><h3>${escapeHtml(r.label)}</h3><strong>${value(r.current, percent)}</strong>
    <div class="hint">上期 ${value(r.previous, percent)}　${delta(r, percent)}</div></section>`;
    })
    .join('')}</div>`;
}
