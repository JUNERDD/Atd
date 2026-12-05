import { createHash } from 'node:crypto';

const definePlugin = (definition) =>
  Object.defineProperty({ ...definition }, Symbol.for('atd.definePlugin'), { value: true });

const API = 'https://api.github.com';
const VIEW = 'radar';
const OPEN_COMMAND = 'show-radar';
const SYMBOL = 'arrow.triangle.pull';
const STATE_KEY = 'radar';
const SEEN_KEY = 'seen-reviews';
const MINUTE = 60_000;

/** Items asked of GitHub per kind; the list shows `SHOWN` of them to stay within the view limits. */
const PER_PAGE = 50;
const SHOWN = 25;
/** A list checked this recently opens without a new check. */
const FRESH_MS = 2 * MINUTE;
/** A view refresh this soon after a check is the check's own `views.refresh`, not a Retry. */
const SETTLED_MS = 5_000;
/** How long a review request is remembered after it left the list, so it never notifies twice. */
const SEEN_TTL_MS = 14 * 24 * 60 * MINUTE;
const REFRESH_CHOICES = [15, 30, 60, 120];
const DIFF_CHARS = 60_000;
const BODY_CHARS = 4_000;

/** What can wait on you, in the order the list shows it. `web` is GitHub's page for the query. */
const KINDS = [
  {
    id: 'review',
    tool: 'reviewRequested',
    query: 'is:open is:pr review-requested:@me archived:false',
    web: 'pulls',
  },
  {
    id: 'changes',
    tool: 'changesRequested',
    query: 'is:open is:pr author:@me review:changes_requested archived:false',
    web: 'pulls',
  },
  {
    id: 'assigned',
    tool: 'assignedIssues',
    query: 'is:open is:issue assignee:@me archived:false',
    web: 'issues',
  },
];
const TOOL_KINDS = {
  review_requested: 'review',
  changes_requested: 'changes',
  assigned_issues: 'assigned',
};

const LINKS = {
  fineToken: 'https://github.com/settings/personal-access-tokens/new',
  classicToken:
    'https://github.com/settings/tokens/new?description=Atd%20GitHub%20Radar&scopes=repo',
  tokens: 'https://github.com/settings/tokens',
  reviews: 'https://github.com/pulls/review-requested',
};

// Lucide glyphs (ISC) as host view icons.
const icon = (...elements) => ({ strokeWidth: 2, elements });
const ICONS = {
  pr: icon(
    { type: 'circle', cx: 18, cy: 18, r: 3 },
    { type: 'circle', cx: 6, cy: 6, r: 3 },
    { type: 'path', d: 'M13 6h3a2 2 0 0 1 2 2v7' },
    { type: 'line', x1: 6, y1: 9, x2: 6, y2: 21 },
  ),
  draft: icon(
    { type: 'circle', cx: 18, cy: 18, r: 3 },
    { type: 'circle', cx: 6, cy: 6, r: 3 },
    { type: 'path', d: 'M18 6V5' },
    { type: 'path', d: 'M18 11v-1' },
    { type: 'line', x1: 6, y1: 9, x2: 6, y2: 21 },
  ),
  issue: icon({ type: 'circle', cx: 12, cy: 12, r: 1 }, { type: 'circle', cx: 12, cy: 12, r: 10 }),
  alert: icon(
    { type: 'path', d: 'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3' },
    { type: 'path', d: 'M12 9v4' },
    { type: 'path', d: 'M12 17h.01' },
  ),
  clear: icon({ type: 'circle', cx: 12, cy: 12, r: 10 }, { type: 'path', d: 'm16 9-5.5 5.5L8 12' }),
  key: icon(
    {
      type: 'path',
      d: 'M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z',
    },
    { type: 'circle', cx: 16.5, cy: 7.5, r: 0.5, paint: 'both' },
  ),
};

// ---------------------------------------------------------------------------------------------
// Settings, text and time

function tokenOf(atd) {
  const value = atd.settings.get('token');
  return typeof value === 'string' ? value.trim() : '';
}

function refreshMinutes(atd) {
  const value = Number(atd.settings.get('refreshMinutes'));
  return REFRESH_CHOICES.includes(value) ? value : 15;
}

/** A short, one-way tag of the token, so another account's list is never shown under a new one. */
function accountOf(token) {
  return createHash('sha256').update(token).digest('hex').slice(0, 16);
}

function clip(text, max) {
  const chars = Array.from(String(text ?? ''));
  return chars.length <= max
    ? chars.join('')
    : `${chars
        .slice(0, max - 1)
        .join('')
        .trimEnd()}…`;
}

function locale(atd) {
  try {
    return Intl.getCanonicalLocales(atd.language)[0] ?? 'en';
  } catch {
    return 'en';
  }
}

/** A time of day, with the date when it is not today. */
function clock(atd, ms) {
  const date = new Date(ms);
  const today = new Date(Date.now()).toDateString() === date.toDateString();
  const options = today
    ? { hour: 'numeric', minute: '2-digit' }
    : { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };
  return new Intl.DateTimeFormat(locale(atd), options).format(date);
}

/** How long ago `iso` was, such as "3h ago", or nothing when it is not a date. */
function ago(atd, iso) {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return '';
  const seconds = Math.max(0, (Date.now() - at) / 1000);
  const format = new Intl.RelativeTimeFormat(locale(atd), { numeric: 'auto', style: 'narrow' });
  if (seconds < 60) return format.format(0, 'second');
  if (seconds < 3600) return format.format(-Math.floor(seconds / 60), 'minute');
  if (seconds < 86_400) return format.format(-Math.floor(seconds / 3600), 'hour');
  if (seconds < 30 * 86_400) return format.format(-Math.floor(seconds / 86_400), 'day');
  if (seconds < 365 * 86_400) return format.format(-Math.floor(seconds / (30 * 86_400)), 'month');
  return format.format(-Math.floor(seconds / (365 * 86_400)), 'year');
}

const refOf = (item) => `${item.repo}#${item.number}`;

// ---------------------------------------------------------------------------------------------
// GitHub

/** Why GitHub could not be read: `kind` picks the words, `detail` fills them. */
class RadarProblem extends Error {
  constructor(kind, detail = {}) {
    super(kind);
    this.kind = kind;
    this.detail = detail;
  }
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function githubMessage(text) {
  const message = parseJson(text)?.message;
  return typeof message === 'string' ? clip(message.replace(/\s+/g, ' ').trim(), 300) : '';
}

function failureOfCall(error) {
  const code = typeof error?.code === 'string' ? error.code : '';
  if (code === 'capability_denied' || code === 'capability_gone')
    return new RadarProblem('permission');
  if (code === 'payload_too_large') return new RadarProblem('too_large');
  return new RadarProblem('network');
}

function failureOfStatus(status, headers, text) {
  if (status === 401) return new RadarProblem('auth');
  const message = githubMessage(text);
  const retryAfter = Number(headers['retry-after']);
  const reset = Number(headers['x-ratelimit-reset']);
  const exhausted = headers['x-ratelimit-remaining'] === '0';
  const limited =
    status === 429 ||
    (status === 403 && (exhausted || Number.isFinite(retryAfter) || /rate limit/i.test(message)));
  if (limited) {
    const now = Date.now();
    const until =
      Number.isFinite(retryAfter) && retryAfter > 0
        ? now + retryAfter * 1000
        : exhausted && reset > 0
          ? reset * 1000
          : now + MINUTE;
    return new RadarProblem('rate', {
      until: Math.min(Math.max(until, now + 30_000), now + 60 * MINUTE),
    });
  }
  if (status >= 500) return new RadarProblem('github', { status });
  return new RadarProblem('refused', { status, message });
}

/** One GET to the GitHub API; an answer of 400 or more becomes a `RadarProblem`. */
async function github(atd, token, path, accept = 'application/vnd.github+json') {
  let response;
  try {
    response = await atd.net.fetch({
      url: `${API}${path}`,
      headers: {
        accept,
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
        'user-agent': 'Atd-GitHub-Radar',
      },
    });
  } catch (error) {
    throw failureOfCall(error);
  }
  const text = Buffer.from(response.bodyBase64, 'base64').toString('utf8');
  if (response.status >= 400) throw failureOfStatus(response.status, response.headers ?? {}, text);
  return { text, headers: response.headers ?? {} };
}

function itemKey(kind, repo, number) {
  const key = `${kind}:${repo}#${number}`;
  return key.length <= 128
    ? key
    : `${kind}:${createHash('sha256').update(key).digest('hex').slice(0, 32)}`;
}

/** A search result as the plugin keeps it, or null when GitHub sent something unusable. */
function toItem(kind, raw) {
  const repo = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)$/.exec(
    String(raw?.repository_url ?? ''),
  )?.[1];
  const number = raw?.number;
  const url = raw?.html_url;
  if (
    !repo ||
    !Number.isInteger(number) ||
    typeof url !== 'string' ||
    !url.startsWith('https://github.com/')
  )
    return null;
  const labels = Array.isArray(raw.labels) ? raw.labels : [];
  return {
    key: itemKey(kind, repo, number),
    kind,
    repo,
    number,
    title: clip(String(raw.title ?? '').trim(), 200) || `${repo}#${number}`,
    url,
    author: typeof raw.user?.login === 'string' ? raw.user.login : '',
    updatedAt: typeof raw.updated_at === 'string' ? raw.updated_at : '',
    draft: raw.draft === true,
    labels: labels
      .map((label) => (typeof label?.name === 'string' ? clip(label.name, 60) : ''))
      .filter(Boolean)
      .slice(0, 6),
  };
}

async function searchKind(atd, token, kind, perPage = PER_PAGE) {
  const params = new URLSearchParams({
    q: kind.query,
    sort: 'updated',
    order: 'desc',
    per_page: String(perPage),
  });
  let answer;
  try {
    answer = await github(atd, token, `/search/issues?${params}`);
  } catch (error) {
    // Long descriptions can make a page of results too large to carry; a shorter page fits.
    if (error instanceof RadarProblem && error.kind === 'too_large' && perPage > 10)
      return searchKind(atd, token, kind, 10);
    throw error;
  }
  const body = parseJson(answer.text);
  if (!Array.isArray(body?.items)) throw new RadarProblem('failed');
  const items = body.items.map((raw) => toItem(kind.id, raw)).filter(Boolean);
  return {
    total: Number.isInteger(body.total_count)
      ? Math.max(body.total_count, items.length)
      : items.length,
    items,
    incomplete: body.incomplete_results === true,
    ssoPartial: /partial-results/i.test(String(answer.headers['x-github-sso'] ?? '')),
  };
}

// ---------------------------------------------------------------------------------------------
// State

const emptyLists = () =>
  Object.fromEntries(KINDS.map((kind) => [kind.id, { total: 0, items: [] }]));

function blankState(account) {
  return {
    account,
    fetchedAt: 0,
    lastAttemptAt: 0,
    lists: emptyLists(),
    incomplete: false,
    ssoPartial: false,
    problem: null,
    backoffUntil: 0,
  };
}

function readState(atd) {
  const stored = atd.storage.kv.get(STATE_KEY);
  if (!stored || typeof stored !== 'object' || typeof stored.account !== 'string')
    return blankState('');
  const lists = emptyLists();
  for (const kind of KINDS) {
    const list = stored.lists?.[kind.id];
    if (list && Array.isArray(list.items) && Number.isInteger(list.total)) lists[kind.id] = list;
  }
  const number = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
  return {
    account: stored.account,
    fetchedAt: number(stored.fetchedAt),
    lastAttemptAt: number(stored.lastAttemptAt),
    lists,
    incomplete: stored.incomplete === true,
    ssoPartial: stored.ssoPartial === true,
    problem: stored.problem && typeof stored.problem.kind === 'string' ? stored.problem : null,
    backoffUntil: number(stored.backoffUntil),
  };
}

/**
 * Remembers the review requests in `items` and answers the ones never seen before. The first
 * successful check of an account only remembers, so setting the plugin up notifies nothing.
 */
function markSeen(atd, account, items) {
  const now = Date.now();
  const stored = atd.storage.kv.get(SEEN_KEY);
  const known = stored?.account === account && stored.keys && typeof stored.keys === 'object';
  const keys = known ? stored.keys : {};
  const fresh = known ? items.filter((item) => !Object.hasOwn(keys, item.key)) : [];
  const next = {};
  for (const [key, at] of Object.entries(keys))
    if (typeof at === 'number' && now - at < SEEN_TTL_MS) next[key] = at;
  for (const item of items) next[item.key] = now;
  atd.storage.kv.set(SEEN_KEY, { account, keys: next });
  return fresh;
}

async function syncStatus(atd, state) {
  const blocked = state.problem?.kind === 'missing_token' || state.problem?.kind === 'auth';
  const count = blocked ? 0 : state.lists.review.total;
  try {
    await atd.status.set(
      count > 0
        ? { text: count > 99 ? '99+' : String(count), symbol: SYMBOL, command: OPEN_COMMAND }
        : { symbol: SYMBOL, command: OPEN_COMMAND },
    );
  } catch (error) {
    atd.log.warn('Could not update the menu bar item:', error);
  }
}

let running = null;

/** Checks GitHub once, however many callers ask at the same time. Answers `{state, fresh}`. */
function refresh(atd) {
  running ??= check(atd).finally(() => {
    running = null;
  });
  return running;
}

async function check(atd) {
  const token = tokenOf(atd);
  const now = Date.now();
  if (!token) {
    const state = { ...blankState(''), problem: { kind: 'missing_token' } };
    atd.storage.kv.set(STATE_KEY, state);
    await syncStatus(atd, state);
    return { state, fresh: [] };
  }
  const account = accountOf(token);
  const previous = readState(atd);
  const base = previous.account === account ? previous : blankState(account);
  if (base.backoffUntil > now) return { state: base, fresh: [] };
  let state;
  let fresh = [];
  try {
    const results = await Promise.all(KINDS.map((kind) => searchKind(atd, token, kind)));
    const lists = Object.fromEntries(
      KINDS.map((kind, index) => [
        kind.id,
        { total: results[index].total, items: results[index].items },
      ]),
    );
    state = {
      account,
      fetchedAt: now,
      lastAttemptAt: now,
      lists,
      incomplete: results.some((result) => result.incomplete),
      ssoPartial: results.some((result) => result.ssoPartial),
      problem: null,
      backoffUntil: 0,
    };
    fresh = markSeen(atd, account, lists.review.items);
  } catch (error) {
    if (!(error instanceof RadarProblem)) atd.log.error('GitHub check failed:', error);
    const problem =
      error instanceof RadarProblem ? { kind: error.kind, ...error.detail } : { kind: 'failed' };
    // A refused token means the old list can no longer be trusted to be this account's.
    const lists = problem.kind === 'auth' ? { lists: emptyLists(), fetchedAt: 0 } : {};
    state = {
      ...base,
      ...lists,
      lastAttemptAt: now,
      problem,
      backoffUntil: problem.kind === 'rate' ? problem.until : 0,
    };
  }
  atd.storage.kv.set(STATE_KEY, state);
  await syncStatus(atd, state);
  return { state, fresh };
}

/** Whether the background check is due under the user's interval (with room for trigger jitter). */
function isDue(atd, state) {
  return Date.now() - state.lastAttemptAt >= refreshMinutes(atd) * MINUTE - 2 * MINUTE;
}

// ---------------------------------------------------------------------------------------------
// Words for problems

function problemText(atd, problem) {
  const t = (key, params) => atd.t(key, params);
  switch (problem?.kind) {
    case 'missing_token':
      return { title: t('problem.token.title'), detail: t('problem.token.desc') };
    case 'auth':
      return { title: t('problem.auth.title'), detail: t('problem.auth.desc') };
    case 'permission':
      return { title: t('problem.permission.title'), detail: t('problem.permission.desc') };
    case 'rate':
      return {
        title: t('problem.rate.title'),
        detail: t('problem.rate.desc', { time: clock(atd, problem.until) }),
      };
    case 'network':
      return { title: t('problem.network.title'), detail: t('problem.network.desc') };
    case 'github':
      return {
        title: t('problem.github.title'),
        detail: t('problem.github.desc', { status: problem.status }),
      };
    case 'refused':
      return {
        title: t('problem.refused.title'),
        detail: problem.message
          ? t('problem.refused.desc', { message: problem.message })
          : t('problem.refused.status', { status: problem.status }),
      };
    default:
      return { title: t('problem.failed.title'), detail: t('problem.failed.desc') };
  }
}

/** The actions that fix a problem: new token links for a token problem, else a new check. */
function problemActions(atd, problem) {
  const refreshAction = { kind: 'event', id: 'refresh', title: atd.t('action.refresh') };
  if (problem.kind === 'missing_token' || problem.kind === 'auth')
    return [
      { kind: 'url', title: atd.t('action.fineToken'), url: LINKS.fineToken },
      { kind: 'url', title: atd.t('action.classicToken'), url: LINKS.classicToken },
      refreshAction,
    ];
  return [refreshAction];
}

// ---------------------------------------------------------------------------------------------
// The list

function itemRow(atd, item) {
  const ref = refOf(item);
  const updated = ago(atd, item.updatedAt);
  const accessories = [
    ...(item.draft ? [{ text: atd.t('item.draft') }] : []),
    ...(updated
      ? [
          {
            text: updated,
            tooltip: atd.t('item.updated', { date: clock(atd, Date.parse(item.updatedAt)) }),
          },
        ]
      : []),
  ];
  return {
    id: item.key,
    title: item.title,
    subtitle: item.kind !== 'changes' && item.author ? `${ref} · @${item.author}` : ref,
    icon: item.kind === 'assigned' ? ICONS.issue : item.draft ? ICONS.draft : ICONS.pr,
    ...(accessories.length ? { accessories } : {}),
    keywords: [item.repo, item.author, `#${item.number}`, ...item.labels]
      .filter(Boolean)
      .slice(0, 16),
    actions: [
      { kind: 'url', title: atd.t('action.open'), url: item.url },
      ...(item.kind === 'review'
        ? [{ kind: 'event', id: 'review', title: atd.t('action.review') }]
        : []),
      { kind: 'copy', title: atd.t('action.copyLink'), text: item.url },
    ],
  };
}

function kindSection(atd, kind, list) {
  const shown = list.items.slice(0, SHOWN);
  const items = shown.map((item) => itemRow(atd, item));
  if (list.total > shown.length)
    items.push({
      id: `${kind.id}:all`,
      title: atd.t('item.more', { count: list.total }),
      actions: [
        {
          kind: 'url',
          title: atd.t('action.open'),
          url: `https://github.com/${kind.web}?q=${encodeURIComponent(kind.query)}`,
        },
      ],
    });
  return { id: kind.id, title: atd.t(`section.${kind.id}`, { count: list.total }), items };
}

/** Rows above the list when it is not quite current: a failed check, hidden orgs, partial results. */
function noticeSection(atd, state) {
  const items = [];
  if (state.problem) {
    const { title, detail } = problemText(atd, state.problem);
    items.push({
      id: 'notice:problem',
      title,
      subtitle: `${detail} ${atd.t('notice.showingFrom', { time: clock(atd, state.fetchedAt) })}`,
      icon: ICONS.alert,
      actions: problemActions(atd, state.problem),
    });
  }
  if (state.ssoPartial)
    items.push({
      id: 'notice:sso',
      title: atd.t('notice.sso.title'),
      subtitle: atd.t('notice.sso.desc'),
      icon: ICONS.alert,
      actions: [{ kind: 'url', title: atd.t('action.sso'), url: LINKS.tokens }],
    });
  if (state.incomplete)
    items.push({
      id: 'notice:partial',
      title: atd.t('notice.partial.title'),
      subtitle: atd.t('notice.partial.desc'),
      icon: ICONS.alert,
      actions: [{ kind: 'event', id: 'refresh', title: atd.t('action.refresh') }],
    });
  return items.length ? [{ id: 'notice', items }] : [];
}

function radarTree(atd, state, { loading = false } = {}) {
  const title = atd.t('view.radar.title');
  const actions = [
    { kind: 'event', id: 'refresh', title: atd.t('action.refresh') },
    { kind: 'url', title: atd.t('action.openReviews'), url: LINKS.reviews },
  ];
  if (!tokenOf(atd) || state.problem?.kind === 'missing_token') {
    const { title: heading, detail } = problemText(atd, { kind: 'missing_token' });
    return {
      title,
      node: {
        type: 'empty',
        title: heading,
        description: detail,
        icon: ICONS.key,
        actions: problemActions(atd, { kind: 'missing_token' }),
      },
    };
  }
  if (!state.fetchedAt) {
    const problem = state.problem ?? { kind: 'failed' };
    const { title: heading, detail } = problemText(atd, problem);
    if (problem.kind === 'auth' || problem.kind === 'permission')
      return {
        title,
        node: {
          type: 'empty',
          title: heading,
          description: detail,
          icon: problem.kind === 'auth' ? ICONS.key : ICONS.alert,
          actions: problemActions(atd, problem),
        },
      };
    return { title, node: { type: 'error', title: heading, reason: detail, retry: true } };
  }
  const sections = [
    ...noticeSection(atd, state),
    ...KINDS.filter((kind) => state.lists[kind.id].items.length > 0).map((kind) =>
      kindSection(atd, kind, state.lists[kind.id]),
    ),
  ];
  const clear = KINDS.every((kind) => state.lists[kind.id].items.length === 0);
  const checked = atd.t('empty.desc', { time: clock(atd, state.fetchedAt) });
  if (clear && sections.length === 0)
    return {
      title,
      node: {
        type: 'empty',
        title: atd.t('empty.title'),
        description: checked,
        icon: ICONS.clear,
        actions,
      },
      actions,
    };
  if (clear)
    sections.push({
      id: 'clear',
      items: [{ id: 'clear', title: atd.t('empty.title'), subtitle: checked, icon: ICONS.clear }],
    });
  return {
    title,
    node: { type: 'list', sections, ...(loading ? { loading: true } : {}) },
    actions,
  };
}

const render = (atd, options) => ({ kind: 'tree', tree: radarTree(atd, readState(atd), options) });

/**
 * Opening the list: a list checked a moment ago shows as it is; an older one shows at once with a
 * progress mark while a check runs, and reloads when it is done; no list yet waits for the check.
 */
async function openList(atd) {
  const token = tokenOf(atd);
  const state = readState(atd);
  if (!token) {
    if (state.account) await refresh(atd);
    return render(atd);
  }
  if (state.account !== accountOf(token) || !state.fetchedAt) {
    if (state.account !== accountOf(token) || Date.now() - state.lastAttemptAt > SETTLED_MS)
      await refresh(atd);
    return render(atd);
  }
  if (state.backoffUntil > Date.now() || Date.now() - state.lastAttemptAt < FRESH_MS)
    return render(atd);
  refresh(atd)
    .then(() => atd.views.refresh(VIEW))
    .catch((error) => atd.log.warn('Background check failed:', error));
  return render(atd, { loading: true });
}

// ---------------------------------------------------------------------------------------------
// Notifications

async function notify(atd, notice) {
  try {
    await atd.notifications.show({
      title: clip(notice.title, 256),
      body: clip(notice.body, 2000),
      ...(notice.tag ? { tag: notice.tag } : {}),
    });
  } catch (error) {
    atd.log.warn('Could not show a notification:', error);
  }
}

async function notifyNewReviews(atd, fresh) {
  if (fresh.length === 0 || atd.settings.get('notifyReviews') === false) return;
  if (fresh.length === 1) {
    const [item] = fresh;
    await notify(atd, {
      title: atd.t('notice.one.title', { ref: refOf(item) }),
      body: item.author
        ? atd.t('notice.one.body', { title: item.title, author: item.author })
        : item.title,
    });
    return;
  }
  const lines = fresh.slice(0, 3).map((item) => `${refOf(item)} ${item.title}`);
  if (fresh.length > 3) lines.push(atd.t('notice.many.more', { count: fresh.length - 3 }));
  await notify(atd, {
    title: atd.t('notice.many.title', { count: fresh.length }),
    body: lines.join('\n'),
  });
}

// ---------------------------------------------------------------------------------------------
// Review with Atd

/** Started reviews by item key, so a double click does not start two tasks. */
const started = new Map();

function fenceFor(text) {
  const longest = Math.max(0, ...Array.from(text.matchAll(/`+/g), (match) => match[0].length));
  return '`'.repeat(Math.max(3, longest + 1));
}

function cutAtLine(text, max) {
  if (text.length <= max) return text;
  const end = text.lastIndexOf('\n', max);
  return text.slice(0, end > max / 2 ? end : max);
}

/** The pull request's details and diff, each null when GitHub would not give it. */
async function reviewMaterial(atd, token, item) {
  const path = `/repos/${item.repo}/pulls/${item.number}`;
  const [details, diff] = await Promise.all([
    github(atd, token, path).then(
      (answer) => parseJson(answer.text) ?? null,
      () => null,
    ),
    github(atd, token, path, 'application/vnd.github.diff').then(
      (answer) => answer.text,
      () => null,
    ),
  ]);
  return { details, diff };
}

function reviewPrompt(atd, item, { details, diff }) {
  const t = (key, params) => atd.t(key, params);
  const lines = [
    t('review.intro', {
      ref: refOf(item),
      title: item.title,
      author: item.author || 'ghost',
      url: item.url,
    }),
    '',
    t('review.ask'),
    '',
    t('review.material'),
  ];
  if (details && typeof details === 'object') {
    const { head, base, changed_files: files, additions, deletions } = details;
    if (head?.ref && base?.ref && [files, additions, deletions].every(Number.isInteger))
      lines.push(
        '',
        t('review.meta', { head: head.ref, base: base.ref, files, additions, deletions }),
      );
    const body = typeof details.body === 'string' ? details.body.trim() : '';
    const quoted = body
      ? clip(body, BODY_CHARS)
          .split('\n')
          .map((line) => `> ${line}`)
          .join('\n')
      : t('review.noDescription');
    lines.push('', t('review.description'), quoted);
  }
  if (typeof diff === 'string' && diff.trim()) {
    const shown = cutAtLine(diff, DIFF_CHARS).replace(/\n+$/, '');
    const fence = fenceFor(shown);
    lines.push('', t('review.diff'), `${fence}diff`, shown, fence);
    if (shown.length < diff.trimEnd().length)
      lines.push(
        '',
        t('review.cut', { shown: shown.length, total: diff.trimEnd().length, url: item.url }),
      );
  } else {
    lines.push('', t('review.noDiff', { url: item.url }));
  }
  return lines.join('\n');
}

async function startReview(atd, key) {
  const item = readState(atd).lists.review.items.find((entry) => entry.key === key);
  const failure = (title) => ({ kind: 'none', toast: { title: clip(title, 256), failure: true } });
  if (!item) return failure(atd.t('toast.reviewGone'));
  const token = tokenOf(atd);
  if (!token) return failure(atd.t('problem.token.title'));
  const ref = refOf(item);
  if (Date.now() - (started.get(key) ?? 0) < 30_000)
    return { kind: 'none', toast: { title: clip(atd.t('toast.reviewAgain', { ref }), 256) } };
  started.set(key, Date.now());
  try {
    const prompt = reviewPrompt(atd, item, await reviewMaterial(atd, token, item));
    await atd.agent.tasks.create({ prompt });
  } catch (error) {
    started.delete(key);
    if (error?.code === 'capability_denied') return failure(atd.t('toast.reviewPermission'));
    atd.log.warn('Could not start the review:', error);
    return failure(
      atd.t('toast.reviewFailed', { reason: clip(error?.message ?? String(error), 120) }),
    );
  }
  return { kind: 'none', toast: { title: clip(atd.t('toast.reviewStarted', { ref }), 256) } };
}

// ---------------------------------------------------------------------------------------------
// The agent's tool

/** A problem in plain English for the model, which answers the user in their own words. */
const PROBLEM_FOR_MODEL = {
  missing_token:
    "GitHub Radar has no GitHub token yet. Ask the user to paste a personal access token into GitHub token on the Settings tab of GitHub Radar's page in Settings › Extensions (a fine-grained token with read-only access to Pull requests and Issues, or a classic token with the repo scope).",
  auth: "GitHub did not accept the user's token; it may have expired or been revoked. Ask the user to create a new one and replace GitHub token on the Settings tab of GitHub Radar's page in Settings › Extensions.",
  permission:
    "Atd has not been allowed to let GitHub Radar connect to api.github.com. Ask the user to answer the permission request in Atd, or allow it on GitHub Radar's page in Settings › Extensions.",
  rate: 'GitHub rate-limited the request for now.',
  network: 'GitHub could not be reached; the Mac may be offline.',
  github: 'GitHub answered with a server error.',
  refused: 'GitHub refused the request; the token may not have access to those repositories.',
  failed: "GitHub's answer could not be read.",
};

function toolList(list) {
  return {
    total: list.total,
    items: list.items.slice(0, SHOWN).map((item) => ({
      ref: refOf(item),
      title: item.title,
      ...(item.author ? { author: item.author } : {}),
      url: item.url,
      updatedAt: item.updatedAt,
      ...(item.draft ? { draft: true } : {}),
      ...(item.labels.length ? { labels: item.labels } : {}),
    })),
  };
}

async function waitingOnMe(input, atd) {
  const token = tokenOf(atd);
  if (!token)
    return { isError: true, content: [{ type: 'text', text: PROBLEM_FOR_MODEL.missing_token }] };
  let state = readState(atd);
  if (state.account !== accountOf(token) || Date.now() - state.lastAttemptAt >= FRESH_MS)
    ({ state } = await refresh(atd));
  if (!state.fetchedAt) {
    const problem = state.problem?.kind ?? 'failed';
    return {
      isError: true,
      content: [{ type: 'text', text: PROBLEM_FOR_MODEL[problem] ?? PROBLEM_FOR_MODEL.failed }],
    };
  }
  const only = TOOL_KINDS[input?.kind];
  const answer = { checkedAt: new Date(state.fetchedAt).toISOString() };
  if (state.problem)
    answer.note = `${PROBLEM_FOR_MODEL[state.problem.kind] ?? PROBLEM_FOR_MODEL.failed} This list is from the last successful check.`;
  if (state.ssoPartial)
    answer.hidden =
      'Some organizations hide their items until the token is authorized for their single sign-on.';
  for (const kind of KINDS)
    if (!only || only === kind.id) answer[kind.tool] = toolList(state.lists[kind.id]);
  return { content: [{ type: 'text', text: JSON.stringify(answer, null, 2) }] };
}

// ---------------------------------------------------------------------------------------------

export default definePlugin({
  onStart(atd) {
    // Settings arrive after start: restore the menu bar count, then follow token changes.
    (async () => {
      await atd.settings.ready();
      const state = readState(atd);
      await syncStatus(
        atd,
        tokenOf(atd) ? state : { ...blankState(''), problem: { kind: 'missing_token' } },
      );
      atd.settings.onChange(() => {
        const token = tokenOf(atd);
        const current = readState(atd).account;
        if ((token ? accountOf(token) : '') === current) return;
        refresh(atd)
          .then(() => atd.views.refresh(VIEW))
          .catch((error) => atd.log.warn('Check after a settings change failed:', error));
      });
    })().catch((error) => atd.log.warn('Start-up failed:', error));
  },
  commands: {
    async refreshNow(_input, atd) {
      const { state } = await refresh(atd);
      atd.views.refresh(VIEW);
      if (state.problem) {
        const { title, detail } = problemText(atd, state.problem);
        await notify(atd, { title, body: detail, tag: 'radar-refresh' });
        return;
      }
      await notify(atd, {
        title: atd.t('notice.refreshed.title'),
        body: atd.t('notice.refreshed.body', {
          review: state.lists.review.total,
          changes: state.lists.changes.total,
          assigned: state.lists.assigned.total,
        }),
        tag: 'radar-refresh',
      });
    },
  },
  triggers: {
    async backgroundCheck(_input, atd) {
      const state = readState(atd);
      if (!tokenOf(atd) || !isDue(atd, state)) {
        // Atd forgets the menu bar item when it quits; each tick puts the last count back.
        await syncStatus(
          atd,
          tokenOf(atd) ? state : { ...blankState(''), problem: { kind: 'missing_token' } },
        );
        return;
      }
      const { fresh } = await refresh(atd);
      await notifyNewReviews(atd, fresh);
      atd.views.refresh(VIEW);
    },
  },
  tools: {
    waiting_on_me: waitingOnMe,
  },
  views: {
    async radar(request, atd) {
      const event = request?.event ?? { type: 'load' };
      if (event.type === 'action') {
        if (event.action === 'review' && typeof event.item === 'string')
          return startReview(atd, event.item);
        if (event.action === 'refresh') {
          await refresh(atd);
          return render(atd);
        }
        return { kind: 'none' };
      }
      if (event.type === 'refresh') {
        // Either a check that just finished asked for this, or the user chose Retry.
        if (running) await running;
        else if (Date.now() - readState(atd).lastAttemptAt > SETTLED_MS) await refresh(atd);
        return render(atd);
      }
      return openList(atd);
    },
  },
});
