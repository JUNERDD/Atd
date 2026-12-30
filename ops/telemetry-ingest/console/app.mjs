import pages from 'atd:catalog';
import { allKeys, boardCsv, isoDay, readSummary, shift, span, validRange } from './model.mjs';
import { chart, escapeHtml, highlights, interval, number } from './charts.mjs';

const element = (id) => document.getElementById(id);
const page = pages.find((p) => p.route === location.pathname) ?? pages[0];
const keys = allKeys(pages);
const pageKeys = allKeys([page]);
const hasData = (period) => Array.from(period.totals.keys()).some((key) => pageKeys.has(key));
const from = element('from');
const to = element('to');
const preset = element('preset');
const statusLine = element('status');
const dashboard = element('dashboard');
const retry = element('retry');
const download = element('export');
let pending;
let current;

function updateNav(query) {
  element('pages').innerHTML = pages
    .map(
      (p, i) =>
        `<a href="${p.route}?${escapeHtml(query)}"${p === page ? ' aria-current="page"' : ''}><span>0${i + 1}</span>${escapeHtml(p.name)}</a>`,
    )
    .join('');
}

function health(data) {
  const indicators = {
    数据覆盖日: (p) => p.coverage + ' / ' + p.days.length,
    有接收记录的天数: (p) => p.receipts + ' / ' + p.days.length,
    '已接收 v3 汇总': (p) => number(p.accepted),
    重复汇总: (p) => number(p.duplicates),
    '旧版 v2 汇总': (p) => number(p.legacy),
  };
  const rows = Object.entries(indicators)
    .map(
      ([label, read]) =>
        `<tr><th scope="row">${label}</th><td>${read(data.now)}</td><td>${read(data.prior)}</td></tr>`,
    )
    .join('');
  const dates = data.now.days
    .map(
      (d) =>
        `<tr><th scope="row">${d.day}</th><td>${d.values.size ? '有' : '—'}</td>
     ${['accepted', 'duplicates', 'legacy'].map((k) => `<td>${number(d.health?.[k] ?? null)}</td>`).join('')}</tr>`,
    )
    .join('');
  return `<details class="health card"><summary>接收健康与数据覆盖 <span>本期 ${data.now.coverage} / ${data.now.days.length} 天有汇总</span></summary>
    <p class="hint">此处统计所有看板的接收记录。v3 按汇总份数计，重复与旧版 v2 数据不计入图表。数据覆盖日指至少收到一项 v3 指标的天数。</p>
    <table><thead><tr><th scope="col">项目</th><th scope="col">本期</th><th scope="col">上期</th></tr></thead><tbody>${rows}</tbody></table>
    <details><summary>逐日接收情况</summary><div class="scroll daily"><table><thead><tr><th scope="col">日期</th><th scope="col">v3 指标</th><th scope="col">已接收</th><th scope="col">重复</th><th scope="col">旧版</th></tr></thead>
    <tbody>${dates}</tbody></table></div></details></details>`;
}

const chartGroup = {
  '/overview': '任务量与完成率',
  '/activation': '授权与活跃分布',
  '/ai': '推理耗时',
  '/features': '工具、子智能体与插件',
  '/stability': '稳定性与任务失败原因',
  '/feedback': '回答、记忆与反馈入口',
}[page.route];

function render(data, hasRows) {
  const missing =
    data.now.coverage < data.now.days.length || data.prior.coverage < data.prior.days.length;
  const sections = page.sections.map((s, i) => {
    const title = i === 0 ? chartGroup : s.title;
    const note = s.panels.some((p) => p.kind === 'duration')
      ? '<p class="hint">按累计次数定位分位数，仅显示所在区间。区间含下界、不含上界。高级功能的耗时需同时开启性能与高级功能统计。</p>'
      : '';
    return `<section id="part-${i}"><h2>${escapeHtml(title)}</h2>${note}
      <div class="grid">${s.panels.map((panel) => chart(panel, data)).join('')}</div></section>`;
  });
  const links = page.sections
    .map((s, i) => `<a href="#part-${i}">${escapeHtml(i === 0 ? chartGroup : s.title)}</a>`)
    .join('');
  const empty = hasRows
    ? ''
    : `<div class="empty"><h2>本期暂无此看板的数据</h2>
    <p>可调整起止日期或稍后刷新。没有收到汇总时，无法判断使用量。</p></div>`;
  const comparing = [data.prior, data.week, data.lastWeek].some(hasData);
  const note = `<p class="hint">时区为 UTC，按接收日汇总。今日仍在更新。指标受自愿授权、延迟发送和每日限额影响，不能换算为人数。空白或“—”表示缺少记录或无法比较。</p>`;
  return `<p class="range">本期 ${interval(data.now)}　上期 ${interval(data.prior)}</p>
    ${missing ? '<p class="notice">部分日期没有 v3 汇总。图表仅比较有记录的次数，覆盖天数不同会影响结果。</p>' : ''}
    ${empty}${hasRows ? highlights(page, data) : ''}${health(data)}${note}
    ${hasRows || comparing ? `<nav class="links" aria-label="本页分组">${links}</nav>${sections.join('')}` : ''}
    <a class="back" href="#main">返回顶部 ↑</a>`;
}

function exportData() {
  if (!current) return;
  const csv = boardCsv(page, current.now);
  const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.download = `atd-${page.route.slice(1)}-${current.now.from}-${current.now.to}.csv`;
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function controls() {
  const today = isoDay();
  from.max = to.max = today;
  from.min = to.min = shift(today, -179);
  const days = span(from.value, to.value);
  preset.value = to.value === today && [1, 7, 14, 30, 90].includes(days) ? String(days) : '';
}

async function load() {
  controls();
  const range = { from: from.value, to: to.value };
  if (!validRange(range)) {
    element('invalid').textContent = '请选择过去 180 天内的连续 1 至 90 个 UTC 自然日。';
    return;
  }
  element('invalid').textContent = '';
  pending?.abort();
  const request = (pending = new AbortController());
  const timer = setTimeout(() => request.abort(), 30000);
  const query = new URLSearchParams(range).toString();
  history.replaceState(null, '', page.route + '?' + query);
  updateNav(query);
  current = null;
  retry.hidden = true;
  download.disabled = true;
  dashboard.replaceChildren();
  dashboard.setAttribute('aria-busy', 'true');
  statusLine.textContent = '正在读取每日汇总…';
  document.title = page.name + ' · Atd 遥测';
  let error = '暂时无法读取每日汇总，请稍后重试。';
  try {
    const res = await fetch('/api/summary?' + query, {
      signal: request.signal,
      cache: 'no-store',
      credentials: 'same-origin',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
    });
    if (res.status === 401 || res.status === 403) {
      error = '访问权限已失效，请刷新页面重新验证。';
      throw new Error('Unauthorized');
    }
    if (!res.ok) throw new Error('Unavailable');
    const data = readSummary(await res.json(), range, keys);
    if (request !== pending) return;
    const hasRows = hasData(data.now);
    dashboard.innerHTML = render(data, hasRows);
    current = data;
    download.disabled = !hasRows;
    statusLine.textContent =
      '快照时间 ' + data.asOf.slice(0, 16).replace('T', ' ') + ' UTC · 通常延迟约 1 分钟';
  } catch {
    if (request !== pending) return;
    statusLine.textContent = request.signal.aborted ? '读取汇总超时，请重试。' : error;
    retry.hidden = false;
  } finally {
    clearTimeout(timer);
    if (request === pending) dashboard.removeAttribute('aria-busy');
  }
}

element('dates').addEventListener('submit', (event) => {
  event.preventDefault();
  void load();
});
retry.addEventListener('click', () => void load());
download.addEventListener('click', exportData);
window.addEventListener('pagehide', () => {
  pending?.abort();
  pending = null;
  current = null;
  dashboard.replaceChildren();
  download.disabled = true;
});
window.addEventListener('pageshow', (event) => {
  if (event.persisted) void load();
});
for (const input of [from, to])
  input.addEventListener('input', () => {
    preset.value = '';
  });
preset.addEventListener('change', () => {
  if (!preset.value) return;
  to.value = isoDay();
  from.value = shift(to.value, 1 - Number(preset.value));
  void load();
});
element('title').textContent = page.name;
element('subtitle').textContent = page.sections[0].title.split(' · ').slice(1).join(' · ');
const params = new URLSearchParams(location.search);
const range = { from: params.get('from'), to: params.get('to') };
if (validRange(range)) {
  from.value = range.from;
  to.value = range.to;
} else {
  to.value = isoDay();
  from.value = shift(to.value, -29);
}
void load();
