/**
 * PII Shield runtime: zero-dependency ESM plugin for Atd.
 *
 * - `input.transform`: masks personal data in outgoing user prompts (Redact mode) or pauses the
 *   message with a warning listing which categories were found (Warn mode).
 * - `tool.after`: masks personal data in tool outputs (Redact mode) or attaches a warning note
 *   without altering the text (Warn mode). Files on disk are never modified.
 * - `showStatus` (`/pii-status`): reports mode, enabled categories and today's tally via banner.
 */

const definePlugin = (definition) =>
  Object.defineProperty({ ...definition }, Symbol.for('atd.definePlugin'), { value: true });

const INPUT_LIMIT = 65_536;
const CONTENT_LIMIT = 65_536;
const REASON_LIMIT = 500;
const TALLY_KEY = 'tally';

const KINDS = ['card', 'iban', 'ssn', 'email', 'phone'];
const SETTING_KEYS = {
  email: 'detectEmail',
  phone: 'detectPhone',
  card: 'detectCard',
  ssn: 'detectSsn',
  iban: 'detectIban',
};

const PLACEHOLDERS = {
  email: '[redacted: email]',
  phone: '[redacted: phone]',
  card: '[redacted: card]',
  ssn: '[redacted: ssn]',
  iban: '[redacted: iban]',
};

const EXAMPLE_DOMAINS = new Set([
  'example.com',
  'example.org',
  'example.net',
  'example.edu',
  'test.local',
  'localhost',
]);

/** Expected IBAN character lengths for common ISO 3166-1 country codes. */
const IBAN_LENGTHS = {
  AL: 28,
  AD: 24,
  AT: 20,
  AZ: 28,
  BH: 22,
  BE: 16,
  BA: 20,
  BR: 29,
  BG: 22,
  CR: 22,
  HR: 21,
  CY: 28,
  CZ: 24,
  DK: 18,
  DO: 28,
  EE: 20,
  FO: 18,
  FI: 18,
  FR: 27,
  GE: 22,
  DE: 22,
  GI: 23,
  GR: 27,
  GL: 18,
  GT: 28,
  HU: 28,
  IS: 26,
  IE: 22,
  IL: 23,
  IT: 27,
  JO: 30,
  KZ: 20,
  KW: 30,
  LV: 21,
  LB: 28,
  LI: 21,
  LT: 20,
  LU: 20,
  MT: 31,
  MR: 27,
  MU: 30,
  MC: 27,
  MD: 24,
  ME: 22,
  NL: 18,
  NO: 15,
  PK: 24,
  PS: 29,
  PL: 28,
  PT: 25,
  QA: 29,
  RO: 24,
  SM: 27,
  SA: 24,
  RS: 22,
  SK: 24,
  SI: 19,
  ES: 24,
  SE: 24,
  CH: 21,
  TN: 24,
  TR: 26,
  AE: 23,
  GB: 22,
  UA: 29,
};

const CARD_RE = /(?<![A-Za-z0-9_.\-+/])(?:\d[ -]?){12,18}\d(?![A-Za-z0-9_.\-+/])/g;
const IBAN_RE =
  /(?<![A-Za-z0-9])([A-Z]{2}\d{2}(?:[ -]?[A-Z0-9]{4}){2,7}(?:[ -]?[A-Z0-9]{1,4})?)(?![A-Za-z0-9])/g;
const SSN_RE = /(?<![A-Za-z0-9\-/])(\d{3})([ -])(\d{2})\2(\d{4})(?![A-Za-z0-9\-/])/g;
const EMAIL_RE =
  /(?<![A-Za-z0-9._%+\-/])([A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+)(?![A-Za-z0-9._%+-])/g;
const PHONE_RE =
  /(?<![A-Za-z0-9_.\-+/])(?:\+[1-9]\d{0,2}[ .-]\(?\d{1,4}\)?(?:[ .-]\d{2,5}){2,4}|\(\d{3}\)[ .-]\d{3}[ .-]\d{4}|[2-9]\d{2}[ -][2-9]\d{2}[ -]\d{4}|1[3-9]\d[ -]?\d{4}[ -]?\d{4})(?![A-Za-z0-9_.\-+/])/g;

const CUT_MARKER =
  '[PII Shield: remaining output was omitted because it exceeded the inspection size limit.]';

function clip(text, limit) {
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

/** Standard Luhn mod-10 checksum for payment card numbers. */
function isLuhnValid(digits) {
  let sum = 0;
  let doubleNext = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let n = digits.charCodeAt(i) - 48;
    if (doubleNext) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    doubleNext = !doubleNext;
  }
  return sum % 10 === 0;
}

/** Verifies card digit count, known IIN prefix family, and Luhn checksum. */
function isPaymentCard(raw) {
  const digits = raw.replace(/[ -]/g, '');
  if (digits.length < 13 || digits.length > 19) return false;
  if (/^(\d)\1+$/.test(digits)) return false;
  const knownNetwork =
    /^4\d{12}(?:\d{3})?(?:\d{3})?$/.test(digits) ||
    /^(?:5[1-5]\d{14}|2(?:22[1-9]|2[3-9]\d|[3-6]\d{2}|7[01]\d|720)\d{12})$/.test(digits) ||
    /^3[47]\d{13}$/.test(digits) ||
    /^(?:6011|65\d{2}|64[4-9]\d)\d{12}$/.test(digits) ||
    /^62\d{14,17}$/.test(digits) ||
    /^35(?:2[89]|[3-8]\d)\d{12}$/.test(digits);
  return knownNetwork && isLuhnValid(digits);
}

/** Verifies IBAN country length and ISO 7064 Mod-97-10 remainder === 1. */
function isValidIban(raw) {
  const compact = raw.replace(/[ -]/g, '');
  if (compact.length < 15 || compact.length > 34) return false;
  const country = compact.slice(0, 2);
  const expected = IBAN_LENGTHS[country];
  if (!expected || compact.length !== expected) return false;
  const rearranged = compact.slice(4) + compact.slice(0, 4);
  let remainder = 0;
  for (let i = 0; i < rearranged.length; i += 1) {
    const code = rearranged.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      remainder = (remainder * 10 + (code - 48)) % 97;
    } else if (code >= 65 && code <= 90) {
      const value = code - 55;
      remainder = (remainder * 100 + value) % 97;
    } else {
      return false;
    }
  }
  return remainder === 1;
}

/** Excludes SSA-invalid area, group, and serial ranges to avoid numeric false positives. */
function isValidSsn(area, group, serial) {
  const a = Number(area);
  const g = Number(group);
  const s = Number(serial);
  if (a === 0 || a === 666 || a >= 900) return false;
  if (g === 0 || s === 0) return false;
  return true;
}

function isRealEmail(address) {
  const at = address.lastIndexOf('@');
  if (at <= 0) return false;
  const domain = address.slice(at + 1).toLowerCase();
  const tld = domain.slice(domain.lastIndexOf('.') + 1);
  if (tld.length < 2 || !/^[a-z]+$/.test(tld)) return false;
  return !EXAMPLE_DOMAINS.has(domain);
}

function isRealPhone(raw) {
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) return false;
  if (/^(\d)\1+$/.test(digits)) return false;
  // Exclude ISO date-like sequences such as 2026-12-09 or simple version/timestamp clusters.
  if (/^(?:19|20)\d{2}[- .](?:0[1-9]|1[0-2])[- .](?:0[1-9]|[12]\d|3[01])$/.test(raw)) return false;
  return true;
}

function readConfig(atd) {
  const mode = atd.settings.get('mode') === 'warn' ? 'warn' : 'redact';
  const enabled = {};
  for (const kind of KINDS) {
    enabled[kind] = atd.settings.get(SETTING_KEYS[kind]) !== false;
  }
  return { mode, enabled };
}

function scanAndMask(text, enabled) {
  const counts = new Map();
  const mark = (kind) => {
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
    return PLACEHOLDERS[kind];
  };
  let out = text;
  if (enabled.card) {
    out = out.replace(CARD_RE, (match) => (isPaymentCard(match) ? mark('card') : match));
  }
  if (enabled.iban) {
    out = out.replace(IBAN_RE, (match) => (isValidIban(match) ? mark('iban') : match));
  }
  if (enabled.ssn) {
    out = out.replace(SSN_RE, (match, area, _sep, group, serial) =>
      isValidSsn(area, group, serial) ? mark('ssn') : match,
    );
  }
  if (enabled.email) {
    out = out.replace(EMAIL_RE, (match) => (isRealEmail(match) ? mark('email') : match));
  }
  if (enabled.phone) {
    out = out.replace(PHONE_RE, (match) => (isRealPhone(match) ? mark('phone') : match));
  }
  return { text: out, counts };
}

function todayKey() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function readTally(atd) {
  const day = todayKey();
  const stored = atd.storage.kv.get(TALLY_KEY);
  const fresh = stored && typeof stored === 'object' && stored.day === day;
  const byKind = {};
  for (const kind of KINDS) {
    const n = fresh && stored.byKind ? Number(stored.byKind[kind]) : 0;
    byKind[kind] = Number.isInteger(n) && n > 0 ? n : 0;
  }
  const redacted = fresh && Number.isInteger(stored.redacted) ? stored.redacted : 0;
  const warned = fresh && Number.isInteger(stored.warned) ? stored.warned : 0;
  return { day, redacted, warned, byKind };
}

function recordTally(atd, mode, counts) {
  try {
    const tally = readTally(atd);
    let total = 0;
    for (const [kind, n] of counts) {
      tally.byKind[kind] = (tally.byKind[kind] ?? 0) + n;
      total += n;
    }
    if (mode === 'warn') tally.warned += total;
    else tally.redacted += total;
    atd.storage.kv.set(TALLY_KEY, tally);
  } catch (error) {
    atd.log.warn('Could not persist PII Shield tally:', error);
  }
}

function formatKinds(atd, counts) {
  return KINDS.filter((kind) => (counts.get(kind) ?? 0) > 0)
    .map((kind) => {
      const n = counts.get(kind);
      const label = atd.t(`kind.${kind}`);
      return n > 1 ? atd.t('note.kindCount', { count: n, label }) : label;
    })
    .join(atd.t('note.separator'));
}

function withoutPartialLine(text) {
  const nl = text.lastIndexOf('\n');
  return nl > 0 && nl >= text.length - 4096 ? text.slice(0, nl) : text;
}

function withCutMarker(text) {
  const room = CONTENT_LIMIT - CUT_MARKER.length - 1;
  let head = text;
  if (head.length > room) {
    head = head.slice(0, room);
    const nl = head.lastIndexOf('\n');
    if (nl > 0) head = head.slice(0, nl);
  }
  return `${head}\n${CUT_MARKER}`;
}

export default definePlugin({
  hooks: {
    'input.transform'(payload, atd) {
      const text = typeof payload?.text === 'string' ? payload.text : '';
      if (!text) return null;
      const { mode, enabled } = readConfig(atd);
      if (!KINDS.some((kind) => enabled[kind])) return null;
      const { text: masked, counts } = scanAndMask(text, enabled);
      if (counts.size === 0) return null;
      recordTally(atd, mode, counts);
      if (mode === 'warn') {
        return {
          handled: true,
          reply: clip(atd.t('prompt.warn', { kinds: formatKinds(atd, counts) }), REASON_LIMIT),
        };
      }
      return { text: masked.length <= INPUT_LIMIT ? masked : masked.slice(0, INPUT_LIMIT) };
    },

    'tool.after'(payload, atd) {
      const text = typeof payload?.content === 'string' ? payload.content : '';
      const truncated = payload?.truncated === true;
      if (!text) return null;
      const { mode, enabled } = readConfig(atd);
      if (!KINDS.some((kind) => enabled[kind])) return null;
      const inspectable = truncated ? withoutPartialLine(text) : text;
      const { text: masked, counts } = scanAndMask(inspectable, enabled);
      if (mode === 'warn') {
        if (counts.size === 0) return null;
        recordTally(atd, 'warn', counts);
        const total = [...counts.values()].reduce((a, b) => a + b, 0);
        const key = total === 1 ? 'note.warnOne' : 'note.warnMany';
        return {
          note: clip(atd.t(key, { count: total, kinds: formatKinds(atd, counts) }), REASON_LIMIT),
        };
      }
      const cut = truncated || masked.length > CONTENT_LIMIT;
      if (counts.size === 0 && !cut) return null;
      if (counts.size > 0) recordTally(atd, 'redact', counts);
      const total = [...counts.values()].reduce((a, b) => a + b, 0);
      const parts = [];
      if (total > 0) {
        const key = total === 1 ? 'note.redactedOne' : 'note.redactedMany';
        parts.push(atd.t(key, { count: total, kinds: formatKinds(atd, counts) }));
      }
      if (cut) parts.push(atd.t('note.cut'));
      const joiner = String(atd.language ?? '').startsWith('zh') ? '' : ' ';
      return {
        content: cut ? withCutMarker(masked) : masked,
        note: clip(parts.join(joiner), REASON_LIMIT),
      };
    },
  },

  commands: {
    async showStatus(input, atd) {
      const arg = typeof input?.text === 'string' ? input.text.trim().toLowerCase() : '';
      if (arg === 'reset' || arg === 'clear') {
        atd.storage.kv.set(TALLY_KEY, {
          day: todayKey(),
          redacted: 0,
          warned: 0,
          byKind: Object.fromEntries(KINDS.map((k) => [k, 0])),
        });
        await atd.notifications.show({
          title: atd.t('status.resetTitle'),
          body: atd.t('status.resetBody'),
          tag: 'pii-status',
        });
        return;
      }
      const { mode, enabled } = readConfig(atd);
      const tally = readTally(atd);
      const enabledLabels = KINDS.filter((k) => enabled[k]).map((k) => atd.t(`kind.${k}`));
      const enabledText =
        enabledLabels.length > 0
          ? enabledLabels.join(atd.t('note.separator'))
          : atd.t('status.noneEnabled');
      const modeLabel = atd.t(mode === 'warn' ? 'status.modeWarn' : 'status.modeRedact');
      const total = tally.redacted + tally.warned;
      let body;
      if (total === 0) {
        body = atd.t('status.empty', { enabled: enabledText });
      } else {
        const countMap = new Map(
          KINDS.filter((k) => tally.byKind[k] > 0).map((k) => [k, tally.byKind[k]]),
        );
        body = atd.t('status.summary', {
          redacted: tally.redacted,
          warned: tally.warned,
          details: formatKinds(atd, countMap),
          enabled: enabledText,
        });
      }
      await atd.notifications.show({
        title: atd.t('status.title', { mode: modeLabel }),
        body: clip(body, 1900),
        tag: 'pii-status',
      });
    },
  },
});
