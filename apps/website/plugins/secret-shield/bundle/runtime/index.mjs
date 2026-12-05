/**
 * Secret Shield's runtime: one self-contained ES module with no imports.
 *
 * - `tool.after` replaces secret values in every tool result with `[hidden: <kind>]` placeholders
 *   before the model reads it, keeping variable names, and counts what it hid (never the values).
 * - `tool.before` asks (or refuses, per setting) before the agent changes, deletes, moves, stages
 *   or uploads a credential file, through the file tools or a shell command, and refuses calls that
 *   would write one of its placeholders where a real secret belongs. Reads pass: their output is
 *   redacted.
 * - The `activity` view shows today's counts.
 *
 * Both hooks must answer within 2 s and run on every tool call, so everything here is plain string
 * work with bounded regular expressions; nothing waits on I/O.
 */

const definePlugin = (definition) =>
  Object.defineProperty({ ...definition }, Symbol.for('atd.definePlugin'), { value: true });

/** The hook boundary's limits: a result's text and a reason or note, in characters. */
const CONTENT_LIMIT = 65_536;
const REASON_LIMIT = 500;

// ---------------------------------------------------------------------------------------------
// Secret kinds and placeholders
// ---------------------------------------------------------------------------------------------

/**
 * Every kind of secret, in the order notes and the view list them, with the English label its
 * placeholder carries. Placeholders stay English in every language: the model reads them, and
 * `tool.before` recognizes them by this exact text.
 */
const PLACEHOLDER_LABELS = {
  openai: 'OpenAI key',
  anthropic: 'Anthropic key',
  github: 'GitHub token',
  aws: 'AWS key',
  google: 'Google API key',
  slack: 'Slack token',
  stripe: 'Stripe key',
  token: 'access token',
  privateKey: 'private key',
  jwt: 'JSON Web Token',
  password: 'password',
  secret: 'secret',
};
const KINDS = Object.keys(PLACEHOLDER_LABELS);

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const placeholder = (kind) => `[hidden: ${PLACEHOLDER_LABELS[kind]}]`;
const PLACEHOLDER_RE = new RegExp(
  `\\[hidden: (?:${Object.values(PLACEHOLDER_LABELS).map(escapeRegex).join('|')})\\]`,
);

/** How many of digits, upper-case and lower-case letters a value mixes. */
function charClasses(value) {
  return (/\d/.test(value) ? 1 : 0) + (/[A-Z]/.test(value) ? 1 : 0) + (/[a-z]/.test(value) ? 1 : 0);
}

/**
 * Values that stand for a secret without being one: empty, masked, an example, a reference to a
 * variable or template, the name of an environment variable, or one of our own placeholders.
 */
const TRIVIAL_VALUE =
  /^(?:changeme|change[-_ ]?(?:me|this)|your[-_ ].*|.*[-_ ]here|example|sample|placeholder|redacted|hidden|secrets?|password|passwd|pass|pwd|token|key|api[-_ ]?key|null|nil|none|undefined|true|false|yes|no|on|off|todo|tbd|tba|test|testing|dummy|fake|foo|bar|baz|string|str|text|required|optional|env|empty|default|n\/a|unset|not[-_ ]?set)$/i;

function isTrivial(value) {
  if (value.length === 0) return true;
  if (/^[$%@<]|^\{\{|^\[hidden: /.test(value)) return true;
  if (/^(.)\1*$/s.test(value)) return true;
  if (/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(value)) return true;
  return TRIVIAL_VALUE.test(value);
}

/** An identifier or a dotted path in code (`password`, `req.body.password`), not a literal. */
function isCodeRef(value) {
  return /^[A-Za-z_$]+$/.test(value) || /^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)+$/.test(value);
}

/** Plain words (`id_token`, `access-token`): a label, not a credential. */
const isWordy = (value) => /^[A-Za-z]+(?:[-_. ][A-Za-z]+)*$/.test(value);

/** A long mix of character classes with no spaces: what generated keys and tokens look like. */
function looksRandom(value) {
  return (
    value.length >= 16 &&
    !/\s/.test(value) &&
    charClasses(value) >= 2 &&
    !/^[a-z][a-z0-9+.-]*:\/\//i.test(value) &&
    !/^(?:~|\.{1,2})?\//.test(value) &&
    !isCodeRef(value)
  );
}

// ---------------------------------------------------------------------------------------------
// Secrets recognized by their own shape
// ---------------------------------------------------------------------------------------------

/**
 * Each rule's expression has two groups: text it keeps (often empty) and the secret it hides.
 * Provider prefixes are distinctive enough on their own; the generic `sk-` and bearer rules also
 * require a mix of character classes so that slugs and prose never match.
 */
const SHAPE_RULES = [
  { kind: 'anthropic', re: /(\b)(sk-ant-[A-Za-z0-9_-]{20,})/g },
  {
    kind: 'openai',
    re: /(\b)(sk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,})/g,
    valid: (secret) => charClasses(secret.slice(3)) === 3,
  },
  {
    kind: 'github',
    re: /(\b)((?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{22,255})/g,
  },
  { kind: 'aws', re: /(\b)((?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16})(?![A-Za-z0-9])/g },
  { kind: 'google', re: /(\b)(AIza[0-9A-Za-z_-]{35})(?![A-Za-z0-9_-])/g },
  { kind: 'slack', re: /(\b)(xox[abposre]-[A-Za-z0-9-]{10,})/g },
  {
    kind: 'slack',
    re: /(https:\/\/hooks\.slack\.com\/services\/)(T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]{16,})/g,
  },
  {
    kind: 'stripe',
    re: /(\b)((?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9+/=]{24,})/g,
  },
  {
    kind: 'token',
    re: /(\b)(npm_[A-Za-z0-9]{36}|glpat-[A-Za-z0-9_-]{20,}|hf_[A-Za-z0-9]{30,}|SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}|pypi-AgE[A-Za-z0-9_-]{40,}|do[opr]_v1_[a-f0-9]{64}|shp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}|xai-[A-Za-z0-9]{40,}|gsk_[A-Za-z0-9]{40,})/g,
  },
  { kind: 'jwt', re: /(\b)(eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g },
  {
    kind: 'token',
    re: /(\b(?:Bearer|Basic)[ \t]+)([A-Za-z0-9._~+/-]{12,}={0,2})/g,
    valid: (secret) => charClasses(secret) >= 2,
  },
  {
    // A private key stored base64-encoded, as in kubeconfig `client-key-data` or a Kubernetes
    // secret; encoded certificates, which are public, decode to another label and stay.
    kind: 'privateKey',
    re: /(\b)(LS0tLS1CRUdJTi[A-Za-z0-9+/]{20,}={0,2})/g,
    valid: (secret) => encodedPrivateKey(secret),
  },
  {
    // The password of a URL such as postgres://app:<password>@db:5432; the rest stays readable.
    kind: 'password',
    re: /(\b[a-z][a-z0-9+.-]{1,19}:\/\/[^\s:/@'"<>]{0,128}:)([^\s@/'"<>]{1,256})(?=@)/gi,
    valid: (secret) => !isTrivial(secret),
  },
];

function encodedPrivateKey(secret) {
  try {
    const body = secret.replace(/=+$/, '');
    const head = body.slice(0, Math.min(80, body.length - (body.length % 4)));
    return /^-----BEGIN [A-Z0-9 ]*PRIVATE KEY/.test(atob(head));
  } catch {
    return false;
  }
}

/** A private key's label in its PEM armor, such as `RSA PRIVATE KEY` or `PGP PRIVATE KEY BLOCK`. */
const PEM_LABEL = String.raw`((?:[A-Z0-9]+ ){0,3}PRIVATE KEY(?: BLOCK)?)`;
/** What follows a real key's first line: base64 or an armor header, on a real or escaped line. */
const PEM_BODY_START = String.raw`(?=(?:\r?\n|\\n)(?:[A-Za-z0-9+/=]{16}|Proc-Type:|Comment:))`;
const PEM_FULL = new RegExp(
  `-----BEGIN ${PEM_LABEL}-----${PEM_BODY_START}([\\s\\S]*?)-----END \\1-----`,
  'g',
);
/** A key whose end was cut off: everything from its first line to the end of the text. */
const PEM_OPEN = new RegExp(
  `-----BEGIN ${PEM_LABEL}-----${PEM_BODY_START}(?!(?:\\s|\\\\n)*\\[hidden: )[\\s\\S]*$`,
);
/** A key whose first lines were not read (a read that started mid-file): its base64 lines. */
const PEM_TAIL = new RegExp(
  `((?:^|\\n)(?:[A-Za-z0-9+/=]{16,}\\r?\\n)+)(-----END ${PEM_LABEL}-----)`,
);

function hidePrivateKeys(text, hit) {
  let out = text.replace(PEM_FULL, (_match, label, body) => {
    const nl = body.startsWith('\r\n') ? '\r\n' : body.startsWith('\\n') ? '\\n' : '\n';
    return `-----BEGIN ${label}-----${nl}${hit('privateKey')}${nl}-----END ${label}-----`;
  });
  out = out.replace(PEM_OPEN, (_match, label) => `-----BEGIN ${label}-----\n${hit('privateKey')}`);
  return out.replace(PEM_TAIL, (_match, lines, end) => {
    const lead = lines.startsWith('\n') ? '\n' : '';
    return `${lead}${hit('privateKey')}\n${end}`;
  });
}

// ---------------------------------------------------------------------------------------------
// Secrets recognized by the name they are assigned to
// ---------------------------------------------------------------------------------------------

/** Words that make a name secret wherever they appear in it. */
const STRONG_WORDS = new Set([
  'password',
  'passwd',
  'pwd',
  'passphrase',
  'secret',
  'secrets',
  'credential',
  'credentials',
  'creds',
  'apikey',
  'privatekey',
  'secretkey',
  'accesskey',
]);
const PASSWORD_WORDS = new Set(['password', 'passwd', 'pwd', 'passphrase']);
/** Last words of names that hold a credential: `GITHUB_TOKEN`, `NPM_AUTH`, `GITLAB_PAT`. */
const CREDENTIAL_LAST = new Set(['token', 'auth', 'pat', 'apitoken', 'authtoken', 'accesstoken']);
/** Words before `key` that make it a credential rather than a cache, sort or lookup key. */
const CREDENTIAL_KEY_PREV = new Set(
  (
    'api private access auth client master encryption encrypt signing sign session app application ' +
    'account service license licence webhook hmac jwt admin server consumer subscription ssh gpg pgp ' +
    'deploy crypto cipher aes root live prod production bot personal project merchant payment ' +
    'recaptcha captcha turnstile maps openai anthropic claude gemini google gcp aws azure firebase ' +
    'supabase algolia twilio sendgrid mailgun mapbox stripe slack github gitlab cloudflare vercel ' +
    'datadog pusher resend groq mistral cohere replicate deepseek openrouter xai together fireworks ' +
    'pinecone postmark brevo mixpanel amplitude posthog segment shopify paypal braintree plaid notion ' +
    'linear airtable hubspot intercom heroku netlify doppler elevenlabs perplexity voyage huggingface ' +
    'hf serpapi tavily exa brave langsmith wandb'
  ).split(' '),
);
/** Last words that say the name describes a secret rather than holding one. */
const DESCRIPTIVE_LAST = new Set(
  (
    'url uri urls endpoint endpoints host hostname domain port name names id ids path paths file ' +
    'filename files dir directory folder arn type types ttl expiry expires expiration exp length len ' +
    'min max count version region zone header headers enabled enable disabled required policy format ' +
    'algorithm alg field fields label prompt hint rotation ref env var variable prefix suffix size ' +
    'limit timeout mode provider source store manager backend engine location scope scopes kind help ' +
    'text message msg error errors title description desc placeholder pattern regex hash hashed salt ' +
    'strength rule rules reset changed updated created at date time method methods flow grant schema ' +
    'validator validation input form button link page screen view modal dialog component icon ' +
    'visible visibility toggle show column table index threshold'
  ).split(' '),
);

/** `OPENAI_API_KEY`, `apiKey`, `x-api-key` and `APIKey` all become `api key` and so on. */
function nameWords(name) {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/**
 * How sure a name makes us that its value is a secret: 3 for names such as `DB_PASSWORD` or
 * `client_secret` (any literal), 2 for `GITHUB_TOKEN` or `API_KEY` (a value that is not plain
 * words), 1 for other `*_KEY` names (only a random-looking value), else null.
 */
function secretName(name) {
  const words = nameWords(name);
  if (words.length === 0 || words.includes('public') || words.includes('publishable')) return null;
  const last = words[words.length - 1];
  if (DESCRIPTIVE_LAST.has(last)) return null;
  const password = words.some((word) => PASSWORD_WORDS.has(word)) || last === 'pass';
  // AWS secret access keys have no shape of their own, so their name says what they are.
  const kind = password ? 'password' : words.includes('aws') ? 'aws' : 'secret';
  if (password || words.some((word) => STRONG_WORDS.has(word))) {
    return { strength: 3, kind, password };
  }
  if (CREDENTIAL_LAST.has(last)) return { strength: 2, kind, password };
  if (last === 'key' && words.length > 1) {
    return { strength: CREDENTIAL_KEY_PREV.has(words[words.length - 2]) ? 2 : 1, kind, password };
  }
  return null;
}

function acceptsValue(name, value) {
  if (isTrivial(value)) return false;
  if (name.strength === 3) return value.length >= 3;
  if (name.strength === 2) return value.length >= 8 && !isWordy(value);
  return looksRandom(value);
}

/** Code around a value: a call, an operator, a template or a collection, not a literal. */
const looksLikeCode = (value) => /[(){}[\]]|\?\?|\|\||&&|=>|\$\{|\s[-+*/%]\s/.test(value);

/** What precedes a line's own text in tool output: `grep -n`, `cat -n`, diffs and `curl -v`. */
const LINE_PREFIX = String.raw`(?:[^\s:]{1,256}[:-]\d{1,7}[:-][ \t]?|[ \t]*\d{1,7}(?:\t|: )|[<>*+-][ \t]?)?`;
/** `NAME=value`, `export NAME="value"` and `key = value` lines of env, shell and INI files. */
const ASSIGN_LINE = new RegExp(
  `^(${LINE_PREFIX}[ \\t]*(?:export[ \\t]+|set[ \\t]+|declare[ \\t]+-x[ \\t]+)?)([A-Za-z_][\\w.-]{0,127})([ \\t]*=[ \\t]*)(.*)$`,
);
/** `key: value` lines of YAML, HTTP headers and JS objects. */
const COLON_LINE = new RegExp(
  `^(${LINE_PREFIX}[ \\t]*(?:-[ \\t]+)?)(["']?)([A-Za-z_][\\w.-]{0,127})\\2([ \\t]*:[ \\t]+)(.*)$`,
);

/**
 * The span of a line's value that holds the secret, or null. `spaced` is true when the line reads
 * like code or INI (`key = value`); `colon` for `key: value`.
 */
function valueSpan(name, raw, { spaced, colon }) {
  const quote = raw[0];
  if (quote === '"' || quote === "'") {
    let end = 1;
    while (end < raw.length && raw[end] !== quote) end += raw[end] === '\\' ? 2 : 1;
    if (end >= raw.length) return null;
    if (!/^\s*(?:[,;]\s*)?(?:#.*|\/\/.*)?$/.test(raw.slice(end + 1))) return null;
    const value = raw.slice(1, end);
    if (/\s/.test(value) && !name.password) return null;
    return acceptsValue(name, value) ? { start: 1, end } : null;
  }
  let value = raw.replace(/\s+#.*$/, '').trimEnd();
  const codeish = /[,;]$/.test(value);
  if (codeish) value = value.slice(0, -1).trimEnd();
  if (value.length === 0 || looksLikeCode(value)) return null;
  if (/\s/.test(value) && (codeish || spaced || colon || name.strength < 3)) {
    // Unquoted text with spaces is a dotenv value only when the line is NAME=value.
    if (!(name.password && colon && !codeish)) return null;
  }
  // An env line's unquoted value is a literal; elsewhere a bare word may be a variable.
  if ((spaced || colon || codeish) && isCodeRef(value)) return null;
  if ((spaced || codeish) && name.strength < 3 && !looksRandom(value)) return null;
  return acceptsValue(name, value) ? { start: 0, end: value.length } : null;
}

function hideAssignmentLine(line, hit) {
  if (line.length > 4096 || line.includes('[hidden: ')) return line;
  let match = ASSIGN_LINE.exec(line);
  let parts;
  if (match) {
    const [, lead, key, sep, raw] = match;
    parts = { lead: lead + key + sep, key, raw, spaced: /\s/.test(sep), colon: false };
  } else {
    match = COLON_LINE.exec(line);
    if (!match) return line;
    const [, lead, quote, key, sep, raw] = match;
    parts = { lead: lead + quote + key + quote + sep, key, raw, spaced: false, colon: true };
  }
  const name = secretName(parts.key);
  if (!name) return line;
  const span = valueSpan(name, parts.raw, parts);
  if (!span) return line;
  const { raw } = parts;
  return parts.lead + raw.slice(0, span.start) + hit(name.kind) + raw.slice(span.end);
}

/**
 * Assignments inside a line: JSON and code literals (`"apiKey": "…"`, `password = '…'`), query
 * strings (`?access_token=…`) and flags (`--api-key=…`). Whole lines were handled before.
 */
const INLINE_ASSIGN =
  /(?<![\w$.])(["']?)([A-Za-z_][\w.-]{0,127})\1([ \t]*)([=:])([ \t]*)("(?:[^"\\\n]|\\.){1,1024}"|'(?:[^'\\\n]|\\.){1,1024}'|[^\s'"`,;&(){}[\]<>|]{1,1024})/g;

function hideInlineAssignments(text, hit) {
  return text.replace(INLINE_ASSIGN, (match, quote, key, before, sep, after, raw, offset) => {
    const name = secretName(key);
    if (!name) return match;
    const lead = match.slice(0, match.length - raw.length);
    if (raw[0] === '"' || raw[0] === "'") {
      const value = raw.slice(1, -1);
      if (/\s/.test(value) && !name.password) return match;
      return acceptsValue(name, value) ? `${lead}${raw[0]}${hit(name.kind)}${raw[0]}` : match;
    }
    const next = text[offset + match.length] ?? '';
    if ('([{'.includes(next) && next !== '') return match;
    const spaced = before.length > 0 || after.length > 0;
    if (sep === ':' || spaced) return looksRandom(raw) ? lead + hit(name.kind) : match;
    if (isCodeRef(raw)) return match;
    return acceptsValue(name, raw) ? lead + hit(name.kind) : match;
  });
}

/** `.netrc` entries: `machine host login me password <secret>`. */
function hideNetrcPasswords(text, hit) {
  if (!/\bmachine[ \t]+\S/.test(text)) return text;
  return text.replace(/(\bpassword[ \t]+)(\S+)/g, (match, lead, value) =>
    isTrivial(value) ? match : lead + hit('password'),
  );
}

/** The text with every secret it recognizes replaced, and how many of each kind it hid. */
function redact(text) {
  const counts = new Map();
  const hit = (kind) => {
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
    return placeholder(kind);
  };
  let out = hidePrivateKeys(text, hit);
  for (const rule of SHAPE_RULES) {
    out = out.replace(rule.re, (match, kept, secret) =>
      rule.valid && !rule.valid(secret) ? match : kept + hit(rule.kind),
    );
  }
  out = hideNetrcPasswords(out, hit);
  out = out
    .split('\n')
    .map((line) => hideAssignmentLine(line, hit))
    .join('\n');
  out = hideInlineAssignments(out, hit);
  return { text: out, counts };
}

/** What the model reads in place of output past the hook's limit, which it cannot check. */
const CUT_MARKER =
  '[Secret Shield: the rest of this output was left out because it was too long to check for secrets. Read it in smaller parts if you need it.]';

/** Drops a cut-off last line, so that half a secret on it is not left behind. */
function withoutPartialLine(text) {
  const newline = text.lastIndexOf('\n');
  if (newline >= text.length - 4096 && newline > 0) return text.slice(0, newline);
  const tail = text.slice(-4096).search(/[\s"',;][^\s"',;]*$/);
  return tail > 0 ? text.slice(0, text.length - 4096 + tail) : text;
}

/** The text with the cut marker, kept within the hook's content limit. */
function withCutMarker(text) {
  const room = CONTENT_LIMIT - CUT_MARKER.length - 1;
  let head = text;
  if (head.length > room) {
    head = head.slice(0, room);
    const newline = head.lastIndexOf('\n');
    if (newline > 0) head = head.slice(0, newline);
  }
  return `${head}\n${CUT_MARKER}`;
}

// ---------------------------------------------------------------------------------------------
// Credential files
// ---------------------------------------------------------------------------------------------

const CREDENTIAL_NAMES = new Set(['.netrc', '.npmrc', '.pypirc', '.git-credentials']);
/** Folders whose removal takes credentials with them; only deletes and moves check them. */
const CREDENTIAL_FOLDERS = new Set(['.aws', '.kube', '.docker']);

/** A path's segments with `.` and `..` resolved; `~` and `$HOME` stay as written. */
function pathSegments(raw) {
  const segments = [];
  const text = String(raw)
    .trim()
    .replaceAll('\\', '/')
    .replace(/^file:\/\//, '');
  for (const segment of text.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') segments.pop();
    else segments.push(segment);
  }
  return segments;
}

function isCredentialPath(segments, { folders = false } = {}) {
  if (segments.length === 0) return false;
  if (segments.includes('.ssh')) return true;
  const base = segments[segments.length - 1].toLowerCase();
  const parent = (segments[segments.length - 2] ?? '').toLowerCase();
  if (base === '.env') return true;
  if (base.startsWith('.env.') && !/\.(?:example|sample|template)$/.test(base)) return true;
  if (/\.(?:pem|key|p12)$/.test(base) || /^id_(?:rsa|ed25519)/.test(base)) return true;
  if (CREDENTIAL_NAMES.has(base)) return true;
  if (parent === '.aws' && base === 'credentials') return true;
  if (parent === '.kube' && base === 'config') return true;
  if (parent === '.docker' && base === 'config.json') return true;
  return folders && CREDENTIAL_FOLDERS.has(base);
}

/** A shell glob segment as a case-insensitive expression. */
function globRegex(glob) {
  let source = '';
  for (let i = 0; i < glob.length; i += 1) {
    const char = glob[i];
    if (char === '*') source += '[^/]*';
    else if (char === '?') source += '[^/]';
    else if (char === '[' && glob.indexOf(']', i + 2) > i) {
      const end = glob.indexOf(']', i + 2);
      source += `[${glob
        .slice(i + 1, end)
        .replace(/^!/, '^')
        .replace(/\\/g, '\\\\')}]`;
      i = end;
    } else source += escapeRegex(char);
  }
  return new RegExp(`^${source}$`, 'i');
}

/**
 * The user's extra entries: `secrets/` is a folder anywhere in a path, `config/master.key` a path
 * suffix, and a bare name such as `vault.json` or `*.keystore` any file or folder of that name.
 */
function parseExtraPaths(setting) {
  if (typeof setting !== 'string') return [];
  return setting
    .split(/[,\n]/)
    .map((entry) => entry.trim().replaceAll('\\', '/').replace(/^~\//, '').replace(/^\.\//, ''))
    .filter(Boolean)
    .slice(0, 64)
    .map((entry) => ({
      folder: entry.endsWith('/'),
      segments: entry
        .split('/')
        .filter((segment) => segment && segment !== '.')
        .map(globRegex),
    }))
    .filter((extra) => extra.segments.length > 0);
}

function matchesExtra(segments, extra) {
  const count = extra.segments.length;
  const runAt = (start) => extra.segments.every((re, k) => re.test(segments[start + k]));
  if (extra.folder || count === 1) {
    for (let start = 0; start + count <= segments.length; start += 1) {
      if (runAt(start)) return true;
    }
    return false;
  }
  return segments.length >= count && runAt(segments.length - count);
}

/** File names a glob is tried against, so that `rm .env*` or `rm *.pem` counts. */
const GLOB_SAMPLES = [
  '.env',
  '.env.local',
  '.env.production',
  'id_rsa',
  'id_ed25519',
  'server.pem',
  'server.key',
  'store.p12',
  '.netrc',
  '.npmrc',
  '.pypirc',
  '.git-credentials',
  'credentials',
  'config',
  'config.json',
];

/** `a{b,c}` as `ab` and `ac`, up to a few alternatives. */
function expandBraces(token) {
  const match = /^(.*?)\{([^{}]*,[^{}]*)\}(.*)$/.exec(token);
  if (!match) return [token];
  return match[2]
    .split(',')
    .slice(0, 16)
    .map((part) => `${match[1]}${part}${match[3]}`);
}

/** Whether a path, or a shell word that may be a glob, names a protected file. */
function makeProtection(extras) {
  const protectedSegments = (segments, options) =>
    isCredentialPath(segments, options) || extras.some((extra) => matchesExtra(segments, extra));
  return (token, options = {}) => {
    if (typeof token !== 'string' || token === '' || token.startsWith('-')) return false;
    return expandBraces(token).some((candidate) => {
      const segments = pathSegments(candidate);
      if (segments.length === 0) return false;
      const base = segments[segments.length - 1];
      if (!/[*?[]/.test(base)) return protectedSegments(segments, options);
      if (protectedSegments(segments, options)) return true;
      const re = globRegex(base);
      const dirs = segments.slice(0, -1);
      return GLOB_SAMPLES.some(
        (sample) =>
          (sample[0] !== '.' || base[0] === '.') &&
          re.test(sample) &&
          protectedSegments([...dirs, sample], options),
      );
    });
  };
}

// ---------------------------------------------------------------------------------------------
// Shell commands
// ---------------------------------------------------------------------------------------------

/** After its last delimiter line, where the command continues past here-document bodies. */
function skipHeredocBodies(command, start, delimiters) {
  let index = start;
  for (const delimiter of delimiters) {
    while (index < command.length) {
      const end = command.indexOf('\n', index);
      const line = command.slice(index, end === -1 ? command.length : end);
      index = end === -1 ? command.length : end + 1;
      if (line.replace(/^\t+/, '').trimEnd() === delimiter) break;
    }
  }
  return index;
}

/**
 * Splits a shell command into pipelines of simple commands, each `{words, redirects}`, with
 * quotes removed. Lists, subshells, command substitutions and here-document bodies separate or
 * drop as a shell would; it is a reader for decisions, not an interpreter.
 */
function shellSplit(command) {
  const pipelines = [];
  let pipeline = [];
  let words = [];
  let redirects = [];
  let word = null;
  let pending = null;
  let heredocs = [];
  const flushWord = () => {
    if (word === null) return;
    if (pending === '<<' || pending === '<<-') heredocs.push(word);
    else if (pending && pending !== '<<<') redirects.push({ op: pending, target: word });
    else if (!pending) words.push(word);
    word = null;
    pending = null;
  };
  const endSimple = () => {
    flushWord();
    pending = null;
    if (words.length > 0 || redirects.length > 0) pipeline.push({ words, redirects });
    words = [];
    redirects = [];
  };
  const endPipeline = () => {
    endSimple();
    if (pipeline.length > 0) pipelines.push(pipeline);
    pipeline = [];
  };
  const n = command.length;
  let i = 0;
  while (i < n) {
    const c = command[i];
    const next = command[i + 1];
    if (c === '\\') {
      if (next !== '\n') word = (word ?? '') + (next ?? '');
      i += 2;
    } else if (c === "'") {
      const end = command.indexOf("'", i + 1);
      const stop = end === -1 ? n : end;
      word = (word ?? '') + command.slice(i + 1, stop);
      i = stop + 1;
    } else if (c === '"') {
      let j = i + 1;
      let text = '';
      while (j < n && command[j] !== '"') {
        if (command[j] === '\\' && j + 1 < n) {
          text += '"\\$`\n'.includes(command[j + 1]) ? command[j + 1] : command[j] + command[j + 1];
          j += 2;
        } else {
          text += command[j];
          j += 1;
        }
      }
      word = (word ?? '') + text;
      i = j + 1;
    } else if (c === '\n') {
      endPipeline();
      i += 1;
      if (heredocs.length > 0) i = skipHeredocBodies(command, i, heredocs);
      heredocs = [];
    } else if (c === ' ' || c === '\t' || c === '\r') {
      flushWord();
      i += 1;
    } else if (c === '#' && word === null) {
      const end = command.indexOf('\n', i);
      i = end === -1 ? n : end;
    } else if (c === '|') {
      if (next === '|') endPipeline();
      else endSimple();
      i += next === '|' || next === '&' ? 2 : 1;
    } else if (c === '&' && next === '>') {
      flushWord();
      pending = command[i + 2] === '>' ? '&>>' : '&>';
      i += pending.length;
    } else if (c === '&' || c === ';' || c === '(' || c === ')' || c === '`') {
      endPipeline();
      i += c === '&' && next === '&' ? 2 : 1;
    } else if (c === '$' && next === '(') {
      endPipeline();
      i += 2;
    } else if (c === '>' || c === '<') {
      if (word !== null && /^\d+$/.test(word) && !pending) word = null;
      else flushWord();
      let j = i + 1;
      let op = c;
      if (command[j] === '(') {
        // Process substitution: what follows is a command of its own.
        endPipeline();
        i = j + 1;
        continue;
      }
      if (command[j] === c) {
        op = c + c;
        j += 1;
        if (c === '<' && command[j] === '<') {
          op = '<<<';
          j += 1;
        } else if (c === '<' && command[j] === '-') {
          op = '<<-';
          j += 1;
        }
      } else if (c === '>' && command[j] === '|') {
        op = '>|';
        j += 1;
      } else if (c === '<' && command[j] === '>') {
        op = '<>';
        j += 1;
      }
      if (command[j] === '&' && (op === '>' || op === '<' || op === '>>')) {
        // `>&2` duplicates a descriptor; it names no file.
        j += 1;
        while (j < n && /[0-9-]/.test(command[j])) j += 1;
        i = j;
        continue;
      }
      pending = op;
      i = j;
    } else {
      word = (word ?? '') + c;
      i += 1;
    }
  }
  endPipeline();
  return pipelines;
}

const WRITE_REDIRECTS = new Set(['>', '>>', '>|', '&>', '&>>', '<>']);
const CONTROL_WORDS = new Set([
  '{',
  '}',
  '!',
  'if',
  'then',
  'else',
  'elif',
  'do',
  'while',
  'until',
]);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
/** Commands that can send what they read to another machine. */
const SENDERS = new Set([
  'curl',
  'wget',
  'nc',
  'ncat',
  'netcat',
  'socat',
  'telnet',
  'ssh',
  'ftp',
  'sftp',
]);
const DELETERS = new Set(['rm', 'unlink', 'shred', 'srm', 'trash', 'trash-put', 'rmdir']);

const baseName = (word) => word.slice(word.lastIndexOf('/') + 1);

/** Skips leading assignments and wrappers (`sudo`, `env`, `xargs`, …) to the real command. */
function unwrap(words) {
  let index = 0;
  let viaXargs = false;
  const skipOptions = (withValue) => {
    while (index < words.length && words[index].startsWith('-') && words[index] !== '--') {
      if (withValue.test(words[index])) index += 1;
      index += 1;
    }
  };
  for (let guard = 0; guard < 16 && index < words.length; guard += 1) {
    const word = words[index];
    const name = baseName(word);
    if (/^[A-Za-z_]\w*=/.test(word) || CONTROL_WORDS.has(word)) {
      index += 1;
    } else if (name === 'sudo' || name === 'doas') {
      index += 1;
      skipOptions(/^-[ugCDhpTUr]$/);
    } else if (name === 'env') {
      index += 1;
      while (
        index < words.length &&
        (words[index].startsWith('-') || /^[A-Za-z_]\w*=/.test(words[index]))
      ) {
        if (/^-[uCS]$/.test(words[index])) index += 1;
        index += 1;
      }
    } else if (
      ['command', 'builtin', 'exec', 'nohup', 'time', 'caffeinate', 'stdbuf'].includes(name)
    ) {
      index += 1;
      skipOptions(/^$/);
    } else if (name === 'nice' || name === 'ionice') {
      index += 1;
      skipOptions(/^-[nc]$/);
    } else if (name === 'timeout' || name === 'gtimeout') {
      index += 1;
      skipOptions(/^-[sk]$/);
      index += 1;
    } else if (name === 'xargs') {
      index += 1;
      viaXargs = true;
      skipOptions(/^-[IiLnPsdE]$/);
    } else break;
  }
  return { words: words.slice(index), viaXargs };
}

/** Arguments that are not options; `takesValue` options consume the word after them. */
function operands(args, takesValue = /^$/) {
  const out = [];
  let ended = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!ended && arg === '--') ended = true;
    else if (!ended && arg.startsWith('-') && arg !== '-') {
      if (takesValue.test(arg)) i += 1;
    } else out.push(arg);
  }
  return out;
}

/** The value of an option given as `-o value`, `-ovalue`, `--output value` or `--output=value`. */
function optionValues(args, short, long) {
  const values = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (short.includes(arg) || long.includes(arg)) values.push(args[i + 1] ?? '');
    else {
      const longMatch = long.find((option) => arg.startsWith(`${option}=`));
      if (longMatch) values.push(arg.slice(longMatch.length + 1));
      const shortMatch = short.find((option) => option.length === 2 && arg.startsWith(option));
      if (!longMatch && shortMatch && arg.length > 2 && !arg.startsWith('--'))
        values.push(arg.slice(2));
    }
  }
  return values;
}

const isRemote = (arg) => /^(?:[\w.-]+@)?[\w.-]+:(?!\/\/)/.test(arg) || arg.startsWith('rsync://');

/** Per-command readers: each adds `{action, file}` findings for the words it understands. */
const COMMAND_READERS = {
  delete: (args, ctx, add) => {
    for (const file of operands(args))
      if (ctx.protects(file, { folders: true })) add('delete', file);
  },
  mv: (args, ctx, add) => {
    const targets = [
      ...operands(args, /^-[tS]$/),
      ...optionValues(args, ['-t'], ['--target-directory']),
    ];
    for (const file of targets) if (ctx.protects(file, { folders: true })) add('move', file);
  },
  copy: (args, ctx, add) => {
    const files = operands(args, /^-[tSm]$/);
    const dest = optionValues(args, ['-t'], ['--target-directory'])[0] ?? files[files.length - 1];
    if (files.length >= 2 || dest !== files[files.length - 1]) {
      if (dest && ctx.protects(dest)) add('write', dest);
    }
  },
  transfer: (args, ctx, add) => {
    const files = operands(
      args,
      /^-[eFiJlLoPST]$|^--(?:rsh|exclude|include|filter|files-from|port)$/,
    );
    if (files.length < 2) return;
    const dest = files[files.length - 1];
    if (isRemote(dest)) {
      for (const file of files.slice(0, -1))
        if (!isRemote(file) && ctx.protects(file)) add('send', file);
    } else if (ctx.protects(dest)) add('write', dest);
  },
  tee: (args, ctx, add) => {
    for (const file of operands(args)) if (ctx.protects(file)) add('write', file);
  },
  truncate: (args, ctx, add) => {
    for (const file of operands(args, /^-[sr]$/)) if (ctx.protects(file)) add('write', file);
  },
  dd: (args, ctx, add) => {
    for (const arg of args)
      if (arg.startsWith('of=') && ctx.protects(arg.slice(3))) add('write', arg.slice(3));
  },
  inPlace: (args, ctx, add) => {
    if (!args.some((arg) => /^-[A-Za-z]*i/.test(arg) || arg.startsWith('--in-place'))) return;
    for (const file of operands(args, /^-[ef]$|^--(?:expression|file)$/)) {
      if (ctx.protects(file)) add('write', file);
    }
  },
  git: (args, ctx, add) => {
    let index = 0;
    while (index < args.length && args[index].startsWith('-')) {
      index += /^(?:-C|-c|--git-dir|--work-tree|--namespace)$/.test(args[index]) ? 2 : 1;
    }
    const sub = args[index];
    const rest = args.slice(index + 1);
    const files = operands(rest, /^-[m]$/);
    const has = (pattern) => rest.some((arg) => pattern.test(arg));
    const each = (action, options) => {
      for (const file of files) if (ctx.protects(file, options)) add(action, file);
    };
    if (sub === 'rm' && !has(/^--cached$/)) each('delete', { folders: true });
    else if (sub === 'mv') each('move', { folders: true });
    else if (
      sub === 'checkout' ||
      (sub === 'restore' && !(has(/^--staged$|^-S$/) && !has(/^--worktree$|^-W$/)))
    ) {
      each('write');
    } else if (sub === 'add' && !has(/^(?:-n|--dry-run)$/)) each('stage');
    else if (
      sub === 'clean' &&
      has(/^-[A-Za-z]*[xX]/) &&
      !has(/^(?:-[A-Za-z]*n[A-Za-z]*|--dry-run)$/)
    ) {
      add('cleanIgnored', '');
    }
  },
  find: (args, ctx, add) => {
    const removes =
      args.includes('-delete') ||
      args.some(
        (arg, i) =>
          /^-(?:exec|execdir|ok|okdir)$/.test(arg) && DELETERS.has(baseName(args[i + 1] ?? '')),
      );
    if (!removes) return;
    const patterns = args.flatMap((arg, i) =>
      /^-(?:i?name|i?path|i?wholename)$/.test(arg) && args[i + 1] ? [args[i + 1]] : [],
    );
    const roots = [];
    for (const arg of args) {
      if (arg.startsWith('-') || arg === '(' || arg === '!') break;
      roots.push(arg);
    }
    for (const file of [...patterns, ...roots])
      if (ctx.protects(file, { folders: true })) add('delete', file);
  },
  'ssh-keygen': (args, ctx, add) => {
    if (args.some((arg) => /^-[lyBFL]$/.test(arg))) return;
    for (const file of optionValues(args, ['-f'], [])) if (ctx.protects(file)) add('write', file);
  },
  openssl: (args, ctx, add) => {
    for (const file of optionValues(args, ['-out'], [])) if (ctx.protects(file)) add('write', file);
  },
  curl: (args, ctx, add) => {
    for (const file of optionValues(args, ['-o'], ['--output']))
      if (ctx.protects(file)) add('write', file);
    for (const file of optionValues(args, ['-T'], ['--upload-file']))
      if (ctx.protects(file)) add('send', file);
    const data = optionValues(
      args,
      ['-d'],
      ['--data', '--data-binary', '--data-urlencode', '--data-ascii', '--json'],
    );
    for (const value of data) {
      const at = value.indexOf('@');
      if (at !== -1 && ctx.protects(value.slice(at + 1))) add('send', value.slice(at + 1));
    }
    for (const value of optionValues(args, ['-F'], ['--form'])) {
      const file = /=[@<]([^;]+)/.exec(value)?.[1];
      if (file && ctx.protects(file)) add('send', file);
    }
  },
  wget: (args, ctx, add) => {
    for (const file of optionValues(args, ['-O'], ['--output-document']))
      if (ctx.protects(file)) add('write', file);
    for (const file of optionValues(args, [], ['--post-file', '--body-file']))
      if (ctx.protects(file)) add('send', file);
  },
};
const READER_BY_COMMAND = {
  mv: 'mv',
  cp: 'copy',
  install: 'copy',
  ln: 'copy',
  rsync: 'transfer',
  scp: 'transfer',
  tee: 'tee',
  truncate: 'truncate',
  dd: 'dd',
  sed: 'inPlace',
  gsed: 'inPlace',
  perl: 'inPlace',
  ruby: 'inPlace',
  git: 'git',
  find: 'find',
  'ssh-keygen': 'ssh-keygen',
  openssl: 'openssl',
  curl: 'curl',
  wget: 'wget',
};

/** What a shell command would do to protected files, in the order it would do it. */
function readCommand(command, ctx, depth = 0) {
  const findings = [];
  const add = (action, file) => findings.push({ action, file });
  for (const pipeline of shellSplit(command)) {
    // The first protected file an earlier command of the pipeline reads, which a later
    // `curl`, `nc` or `xargs rm` would receive.
    let piped = null;
    for (const { words: raw, redirects } of pipeline) {
      for (const { op, target } of redirects) {
        if (WRITE_REDIRECTS.has(op) && ctx.protects(target)) add('write', target);
      }
      const { words, viaXargs } = unwrap(raw);
      if (words.length === 0) continue;
      const name = baseName(words[0]);
      const args = words.slice(1);
      if (SHELLS.has(name) && depth < 3) {
        const flag = args.findIndex((arg) => /^-[A-Za-z]*c$/.test(arg));
        if (flag !== -1 && args[flag + 1])
          findings.push(...readCommand(args[flag + 1], ctx, depth + 1));
      } else if (name === 'eval' && depth < 3) {
        findings.push(...readCommand(args.join(' '), ctx, depth + 1));
      }
      if (DELETERS.has(name)) COMMAND_READERS.delete(args, ctx, add);
      else if (READER_BY_COMMAND[name]) COMMAND_READERS[READER_BY_COMMAND[name]](args, ctx, add);
      const stdin = redirects.find(({ op, target }) => op === '<' && ctx.protects(target))?.target;
      if (SENDERS.has(name)) {
        const sent = stdin ?? piped;
        if (sent) add('send', sent);
      } else if (viaXargs && piped && (DELETERS.has(name) || name === 'mv')) {
        add(name === 'mv' ? 'move' : 'delete', piped);
      }
      if (!piped && !SENDERS.has(name)) {
        piped = stdin ?? operands(args).find((arg) => ctx.protects(arg)) ?? null;
      }
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------------------------
// Today's activity: counts only, never values or file names
// ---------------------------------------------------------------------------------------------

const ACTIVITY_KEY = 'activity';

function today() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

const count = (value) => (Number.isInteger(value) && value > 0 ? value : 0);

function readActivity(atd) {
  const day = today();
  const stored = atd.storage.kv.get(ACTIVITY_KEY);
  const fresh = stored && typeof stored === 'object' && stored.day === day;
  const hidden = {};
  for (const kind of KINDS) {
    const value = fresh && stored.hidden ? count(stored.hidden[kind]) : 0;
    if (value > 0) hidden[kind] = value;
  }
  return {
    day,
    hidden,
    asked: fresh ? count(stored.asked) : 0,
    refused: fresh ? count(stored.refused) : 0,
    placeholders: fresh ? count(stored.placeholders) : 0,
  };
}

/** Applies `change` to today's record; synchronous, so overlapping hooks cannot lose counts. */
function recordActivity(atd, change) {
  try {
    const activity = readActivity(atd);
    change(activity);
    atd.storage.kv.set(ACTIVITY_KEY, activity);
    atd.views.refresh('activity');
  } catch (error) {
    atd.log.warn('Could not update today’s activity:', error);
  }
}

const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const row = (id, title, value, subtitle) => ({
  id,
  title,
  ...(subtitle ? { subtitle } : {}),
  accessories: [{ text: String(value) }],
});

function activityView(activity, atd) {
  const redacting = atd.settings.get('redact') !== false;
  const refusing = atd.settings.get('onChange') === 'block';
  const hidden = KINDS.filter((kind) => activity.hidden[kind] > 0)
    .sort((a, b) => activity.hidden[b] - activity.hidden[a])
    .map((kind) => row(kind, capitalize(atd.t(`kind.${kind}`)), activity.hidden[kind]));
  const files = [
    ['asked', 'view.files.asked', activity.asked],
    ['refused', 'view.files.refused', activity.refused],
    ['placeholders', 'view.files.placeholder', activity.placeholders],
  ]
    .filter(([, , value]) => value > 0)
    .map(([id, key, value]) => row(id, atd.t(key), value));
  const title = atd.t('view.title');
  if (hidden.length === 0 && files.length === 0) {
    return {
      kind: 'tree',
      tree: {
        title,
        node: {
          type: 'empty',
          title: atd.t('view.empty.title'),
          description: atd.t(redacting ? 'view.empty.on' : 'view.empty.off'),
        },
      },
    };
  }
  const protection = [
    row(
      'redact',
      atd.t('view.redact.title'),
      atd.t(redacting ? 'view.redact.on' : 'view.redact.off'),
      atd.t('view.redact.subtitle'),
    ),
    row('mode', atd.t('view.mode.title'), atd.t(refusing ? 'view.mode.block' : 'view.mode.ask')),
  ];
  const sections = [
    ...(hidden.length > 0
      ? [{ id: 'hidden', title: atd.t('view.section.hidden'), items: hidden }]
      : []),
    ...(files.length > 0
      ? [{ id: 'files', title: atd.t('view.section.files'), items: files }]
      : []),
    { id: 'protection', title: atd.t('view.section.protection'), items: protection },
  ];
  return { kind: 'tree', tree: { title, node: { type: 'list', sections } } };
}

// ---------------------------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------------------------

const clip = (text, limit) => (text.length <= limit ? text : `${text.slice(0, limit - 1)}…`);
const shown = (file) => clip(String(file).replace(/\s+/g, ' ').trim(), 120);

function hiddenNote(atd, counts, cut) {
  const total = [...counts.values()].reduce((sum, value) => sum + value, 0);
  const parts = [];
  if (total > 0) {
    const kinds = KINDS.filter((kind) => counts.has(kind))
      .map((kind) => {
        const label = atd.t(`kind.${kind}`);
        const times = counts.get(kind);
        return times > 1 ? atd.t('note.kindCount', { label, count: times }) : label;
      })
      .join(atd.t('note.separator'));
    parts.push(
      total === 1 ? atd.t('note.one', { kinds }) : atd.t('note.many', { count: total, kinds }),
    );
  }
  if (cut) parts.push(atd.t('note.cut'));
  return clip(parts.join(String(atd.language).startsWith('zh') ? '' : ' '), REASON_LIMIT);
}

/** The answer for a call that would change a credential file, per the user's setting. */
function protect(atd, action, file) {
  const refuse = atd.settings.get('onChange') === 'block';
  const sentence = atd.t(`action.${action}`, { file: shown(file) });
  recordActivity(atd, (activity) => {
    if (refuse) activity.refused += 1;
    else activity.asked += 1;
  });
  return {
    decision: refuse ? 'block' : 'ask',
    reason: clip(refuse ? `${sentence} ${atd.t('suffix.block')}` : sentence, REASON_LIMIT),
  };
}

function refusePlaceholder(atd, reason) {
  recordActivity(atd, (activity) => {
    activity.placeholders += 1;
  });
  return { decision: 'block', reason: clip(reason, REASON_LIMIT) };
}

/** Texts an `edit` call would match or insert, in its current shape and pi's legacy one. */
function editTexts(input) {
  const edits = Array.isArray(input.edits) ? input.edits : [input];
  return edits.flatMap((edit) =>
    edit && typeof edit === 'object'
      ? [edit.oldText, edit.newText].filter((text) => typeof text === 'string')
      : [],
  );
}

/** Tools from MCP servers or other plugins that sound like they change a file they name. */
const CHANGING_TOOL =
  /write|edit|delete|remove|move|rename|patch|append|create|save|put|upload|overwrite/i;
const OWN_TOOLS = new Set(['bash', 'read', 'write', 'edit', 'grep', 'find', 'ls']);
const PATH_FIELDS = [
  'path',
  'file_path',
  'filePath',
  'file',
  'filename',
  'target',
  'destination',
  'dest',
  'source',
  'from',
  'to',
  'new_path',
  'old_path',
  'newPath',
  'oldPath',
];

function beforeTool(call, atd) {
  const tool = String(call?.tool ?? '');
  const input = call?.input && typeof call.input === 'object' ? call.input : {};
  const protects = makeProtection(parseExtraPaths(atd.settings.get('extraPaths')));
  if (tool === 'bash') {
    const command = typeof input.command === 'string' ? input.command : '';
    if (PLACEHOLDER_RE.test(command)) return refusePlaceholder(atd, atd.t('placeholder.command'));
    let findings = [];
    try {
      findings = readCommand(command, { protects });
    } catch (error) {
      // A reader bug must not block every command: `tool.before` blocks the call when it throws.
      atd.log.error('Could not read a shell command:', error);
    }
    return findings.length > 0 ? protect(atd, findings[0].action, findings[0].file) : null;
  }
  if (tool === 'write' || tool === 'edit') {
    const file = typeof input.path === 'string' ? input.path : '';
    const texts = tool === 'write' ? [input.content] : editTexts(input);
    if (texts.some((text) => typeof text === 'string' && PLACEHOLDER_RE.test(text))) {
      return refusePlaceholder(atd, atd.t('placeholder.file', { file: shown(file || '?') }));
    }
    return file && protects(file) ? protect(atd, 'edit', file) : null;
  }
  if (OWN_TOOLS.has(tool) || !CHANGING_TOOL.test(tool)) return null;
  const file = PATH_FIELDS.map((field) => input[field]).find(
    (value) => typeof value === 'string' && protects(value, { folders: true }),
  );
  return file ? protect(atd, 'edit', file) : null;
}

function afterTool(result, atd) {
  if (atd.settings.get('redact') === false) return null;
  const text = typeof result?.content === 'string' ? result.content : '';
  const truncated = result?.truncated === true;
  if (text.length === 0) return null;
  const { text: hidden, counts } = redact(truncated ? withoutPartialLine(text) : text);
  // Placeholders can be longer than what they replace; past the limit Atd would refuse the answer.
  const cut = truncated || hidden.length > CONTENT_LIMIT;
  if (counts.size === 0 && !cut) return null;
  if (counts.size > 0) {
    recordActivity(atd, (activity) => {
      for (const [kind, times] of counts)
        activity.hidden[kind] = (activity.hidden[kind] ?? 0) + times;
    });
  }
  return { content: cut ? withCutMarker(hidden) : hidden, note: hiddenNote(atd, counts, cut) };
}

export default definePlugin({
  hooks: {
    'tool.before': beforeTool,
    'tool.after': afterTool,
  },
  views: {
    activity(_request, atd) {
      return activityView(readActivity(atd), atd);
    },
  },
});
