// Done Ping: when an agent run ends after the time the user chose, or fails, push a short note to
// their phone through ntfy.sh and, if they turn it on, show a banner on this Mac. Atd's own task
// notifications already cover the Mac while the user is not looking (Settings › General › When a
// task finishes), so the Mac banner is opt-in and the phone is the point. Pings carry only the
// outcome, the run time and the token count: the run.end payload has no task title, and no
// capability offers one.

const definePlugin = (definition) =>
  Object.defineProperty({ ...definition }, Symbol.for('atd.definePlugin'), { value: true });

/** ntfy's JSON publishing endpoint: the topic travels in the body, so titles may be any UTF-8. */
const NTFY_URL = 'https://ntfy.sh/';
/** ntfy's topic alphabet and length. */
const TOPIC_NAME = /^[-_A-Za-z0-9]{1,64}$/;
/** A topic pasted as its link, such as `https://ntfy.sh/my-topic`. */
const TOPIC_LINK = /^(?:https?:\/\/)?ntfy\.sh\/([^/?#\s]+)\/?(?:[?#]\S*)?$/i;
/** How long a push may take before the hook stops waiting; observe hooks end after 10 s. */
const PUSH_TIMEOUT_MS = 7000;

const DEFAULTS = {
  minMinutes: 2,
  pingFailed: true,
  pingStopped: false,
  showTokens: true,
  macBanner: false,
};

/** How a run ended, by its final status. Others (none expected at a run's end) never ping. */
const OUTCOMES = {
  completed: 'done',
  failed: 'failed',
  stopped: 'stopped',
  cancelled: 'stopped',
  interrupted: 'stopped',
};

/** ntfy tags become the emoji before the title; failures get a higher priority. */
const NTFY_STYLE = {
  done: { tags: ['white_check_mark'] },
  failed: { tags: ['x'], priority: 4 },
  stopped: { tags: ['stop_button'] },
  test: { tags: ['bell'] },
};

function flag(atd, key) {
  const value = atd.settings.get(key);
  return typeof value === 'boolean' ? value : DEFAULTS[key];
}

function readRules(atd) {
  const minutes = Number(atd.settings.get('minMinutes'));
  return {
    minMinutes:
      Number.isInteger(minutes) && minutes >= 0 && minutes <= 600 ? minutes : DEFAULTS.minMinutes,
    pingFailed: flag(atd, 'pingFailed'),
    pingStopped: flag(atd, 'pingStopped'),
    showTokens: flag(atd, 'showTokens'),
    macBanner: flag(atd, 'macBanner'),
  };
}

/** The topic setting: empty, a valid topic (bare or as its ntfy.sh link), or invalid. */
function readTopic(atd) {
  const raw = atd.settings.get('ntfyTopic');
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (value === '') return { state: 'none' };
  const name = TOPIC_LINK.exec(value)?.[1] ?? value;
  return TOPIC_NAME.test(name) ? { state: 'set', topic: name } : { state: 'invalid' };
}

/**
 * Whether a run's end is worth a ping. Automation runs are left out, as Atd's own notices leave
 * them to their automation; subagent runs are part of their task's run.
 */
function worthAPing(end, outcome, rules) {
  const kind = end.run?.kind;
  if (kind === 'automation' || kind === 'subagent') return false;
  if (outcome === 'failed' && rules.pingFailed) return true;
  if (outcome === 'stopped' && rules.pingStopped) return true;
  return end.durationMs >= rules.minMinutes * 60_000;
}

function formatDuration(ms, atd) {
  const seconds = Number.isFinite(ms) ? Math.max(0, Math.round(ms / 1000)) : 0;
  if (seconds < 60) return atd.t('duration.seconds', { count: seconds });
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return atd.t('duration.minutes', { count: minutes });
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0
    ? atd.t('duration.hours', { hours })
    : atd.t('duration.hoursMinutes', { hours, minutes: rest });
}

/** One decimal below 10, none above: 8.4, 18, 182. */
function shortNumber(value) {
  return String(value < 9.95 ? Math.round(value * 10) / 10 : Math.round(value));
}

/** A token count as people read it: 840, 8.4k, 182k, 1.4M; in Chinese 8400, 18.2 万, 140 万. */
function compactCount(count, atd) {
  if (atd.language.split('-')[0] === 'zh') {
    if (count < 10_000) return String(count);
    if (count < 99_995_000) return `${shortNumber(count / 10_000)} 万`;
    return `${shortNumber(count / 100_000_000)} 亿`;
  }
  if (count < 1000) return String(count);
  if (count < 999_500) return `${shortNumber(count / 1000)}k`;
  return `${shortNumber(count / 1_000_000)}M`;
}

/** Every token of the run, cache reads and writes included, as Atd totals a turn's usage. */
function tokenTotal(usage) {
  if (!usage || typeof usage !== 'object') return 0;
  let total = 0;
  for (const key of ['input', 'output', 'cacheRead', 'cacheWrite']) {
    const value = usage[key];
    if (Number.isFinite(value) && value > 0) total += value;
  }
  return total;
}

function pingText(atd, end, outcome, rules) {
  const title = atd.t(`ping.${outcome}.title`, { duration: formatDuration(end.durationMs, atd) });
  const next = atd.t(`ping.${outcome}.body`);
  const tokens = rules.showTokens ? tokenTotal(end.usage) : 0;
  const body =
    tokens > 0 ? atd.t('ping.withTokens', { count: compactCount(tokens, atd), next }) : next;
  return { title, body };
}

function errorCode(error) {
  return error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('timed out'), { code: 'slow' })), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Publishes one ping on the topic. Answers `{ok: true}` or `{ok: false, reason, status?}`, where
 * `denied` means Atd refused the call: it raises its own permission request then, so the plugin
 * adds nothing.
 */
async function pushToPhone(atd, topic, text, style) {
  if (topic.state !== 'set') return { ok: false, reason: 'badTopic' };
  let response;
  try {
    response = await withTimeout(
      atd.net.fetch({
        url: NTFY_URL,
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: {
          text: JSON.stringify({
            topic: topic.topic,
            title: text.title,
            message: text.body,
            ...style,
          }),
        },
      }),
      PUSH_TIMEOUT_MS,
    );
  } catch (error) {
    const code = errorCode(error);
    atd.log.warn(`The ping did not reach ntfy.sh (${code || 'error'}).`);
    if (code === 'capability_denied' || code === 'capability_gone')
      return { ok: false, reason: 'denied' };
    if (code === 'slow' || code === 'timeout' || code === 'cancelled')
      return { ok: false, reason: 'slow' };
    return { ok: false, reason: 'unreachable' };
  }
  if (response.status < 300) return { ok: true };
  const answer = Buffer.from(response.bodyBase64 ?? '', 'base64')
    .toString('utf8')
    .slice(0, 300);
  atd.log.warn(`ntfy.sh answered ${response.status}: ${answer}`);
  if (response.status === 429) return { ok: false, reason: 'limited' };
  if (response.status === 401 || response.status === 403) return { ok: false, reason: 'reserved' };
  return { ok: false, reason: 'refused', status: response.status };
}

function reasonText(atd, result) {
  return atd.t(`reason.${result.reason}`, { status: result.status ?? '' });
}

/** A Mac banner; a refusal (no permission yet, plugin turned off) is logged, never thrown. */
async function showBanner(atd, notice) {
  try {
    await atd.notifications.show(notice);
    return true;
  } catch (error) {
    atd.log.warn(`The banner was not shown (${errorCode(error) || 'error'}).`);
    return false;
  }
}

/** One banner per task: a later run of the same task replaces its unread one. */
function bannerTag(taskId) {
  const safe = String(taskId ?? '')
    .replace(/[^A-Za-z0-9_-]/g, '')
    .slice(0, 120);
  return safe ? `task-${safe}` : 'task';
}

async function report(atd, key, body) {
  await showBanner(atd, {
    title: atd.t(`${key}.title`),
    body: body ?? atd.t(`${key}.body`),
    tag: 'test-ping',
  });
}

export default definePlugin({
  hooks: {
    async 'run.end'(end, atd) {
      const outcome = OUTCOMES[end?.status];
      if (!outcome) return;
      const rules = readRules(atd);
      if (!worthAPing(end, outcome, rules)) return;
      const topic = readTopic(atd);
      if (topic.state === 'none' && !rules.macBanner) return;
      const text = pingText(atd, end, outcome, rules);
      const phone =
        topic.state === 'none' ? null : await pushToPhone(atd, topic, text, NTFY_STYLE[outcome]);
      if (phone?.ok) atd.log.info(`Pinged the phone: run ${outcome} after ${end.durationMs} ms.`);
      // A push that failed for a reason the user can fix is told on the Mac, even with banners off.
      const failed = phone && !phone.ok && phone.reason !== 'denied' ? phone : null;
      if (!rules.macBanner && !failed) return;
      const body = failed
        ? atd.t('ping.phoneFailed', { body: text.body, reason: reasonText(atd, failed) })
        : text.body;
      await showBanner(atd, { title: text.title, body, tag: bannerTag(end.run?.taskId) });
    },
  },
  commands: {
    async sendTestPing(_input, atd) {
      const topic = readTopic(atd);
      if (topic.state === 'none') {
        await report(atd, readRules(atd).macBanner ? 'test.bannerOnly' : 'test.noTopic');
        return;
      }
      const text = { title: atd.t('test.ping.title'), body: atd.t('test.ping.body') };
      const phone = await pushToPhone(atd, topic, text, NTFY_STYLE.test);
      if (phone.ok) await report(atd, 'test.sent');
      else if (phone.reason === 'denied') await report(atd, 'test.denied');
      else await report(atd, 'test.failed', reasonText(atd, phone));
    },
  },
});
