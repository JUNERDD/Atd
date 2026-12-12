/**
 * Write Fence runtime: zero-dependency ESM plugin for Atd.
 *
 * - Maintains a persisted Read-Only Mode switch surfaced in the macOS menu bar (`status.set`) and
 *   toggled by clicking the status item or running `/toggle-read-only`.
 * - Enforces Read-Only Mode and glob-based protected path boundaries in `tool.before` across
 *   `write`, `edit`, mutating `bash` commands, and third-party mutating tools.
 */

const definePlugin = (definition) =>
  Object.defineProperty({ ...definition }, Symbol.for('atd.definePlugin'), { value: true });

const READ_ONLY_KEY = 'readOnlyOverride';
const TOGGLE_COMMAND = 'toggle-read-only';
const REASON_LIMIT = 500;
const DEFAULT_PROTECTED = '.github/workflows/**, migrations/**, infra/**';

const OWN_READ_TOOLS = new Set(['read', 'grep', 'find', 'ls']);
const MUTATING_TOOL_RE =
  /write|edit|delete|remove|move|rename|patch|append|create|save|put|mkdir|chmod|chown|overwrite|apply|upload/i;

const PATH_FIELDS = [
  'path',
  'file_path',
  'filePath',
  'file',
  'filename',
  'target',
  'destination',
  'dest',
  'new_path',
  'old_path',
  'newPath',
  'oldPath',
];

const SHELL_MUTATORS = new Set([
  'rm',
  'rmdir',
  'unlink',
  'shred',
  'trash',
  'mv',
  'cp',
  'mkdir',
  'touch',
  'chmod',
  'chown',
  'chgrp',
  'ln',
  'tee',
  'truncate',
  'dd',
  'install',
  'patch',
  'rsync',
]);

const GIT_MUTATING_SUBCOMMANDS = new Set([
  'add',
  'am',
  'apply',
  'checkout',
  'cherry-pick',
  'clean',
  'commit',
  'init',
  'merge',
  'mv',
  'pull',
  'push',
  'rebase',
  'reset',
  'restore',
  'revert',
  'rm',
  'stash',
  'switch',
  'tag',
]);

const PKG_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'pip', 'pip3', 'uv', 'brew', 'cargo']);
const PKG_MUTATORS = new Set([
  'add',
  'install',
  'i',
  'remove',
  'rm',
  'uninstall',
  'update',
  'upgrade',
  'publish',
  'link',
  'unlink',
  'init',
]);

const WRAPPERS = new Set([
  'sudo',
  'doas',
  'env',
  'command',
  'builtin',
  'nohup',
  'time',
  'nice',
  'caffeinate',
  'xargs',
  'timeout',
]);

const CONTROL_KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', '{', '!']);
const SHELL_RUNNERS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'ash', 'fish']);
const WRAPPER_VALUE_FLAGS = {
  env: new Set(['-u', '--unset', '-C', '--chdir', '-S', '--split-string', '-P']),
  sudo: new Set(['-u', '--user', '-g', '--group', '-C', '-h', '-p', '-r', '-t', '-T', '-U']),
  doas: new Set(['-u']),
  xargs: new Set(['-I', '-L', '-n', '-P', '-d', '-E', '-s', '-a', '-J', '-R']),
  nice: new Set(['-n']),
  timeout: new Set(['-k', '--kill-after', '-s', '--signal']),
};
const MAX_PARSE_DEPTH = 6;

function clip(text, limit) {
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizePath(raw) {
  if (typeof raw !== 'string') return '';
  const cleaned = raw
    .trim()
    .replaceAll('\\', '/')
    .replace(/^file:\/\//, '')
    .replace(/^\.\//, '');
  const parts = [];
  for (const part of cleaned.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/');
}

function compileSegmentRegex(body) {
  let re = '';
  for (let i = 0; i < body.length; i += 1) {
    if (body[i] === '/' && body[i + 1] === '*' && body[i + 2] === '*' && i + 3 === body.length) {
      // Trailing `/**` matches the directory itself (with or without `/`) and everything beneath it.
      re += '(?:/.*)?';
      i += 2;
    } else if (body[i] === '*' && body[i + 1] === '*') {
      if (body[i + 2] === '/') {
        re += '(?:.*/)?';
        i += 2;
      } else {
        re += '.*';
        i += 1;
      }
    } else if (body[i] === '*') {
      re += '[^/]*';
    } else if (body[i] === '?') {
      re += '[^/]';
    } else {
      re += escapeRegex(body[i]);
    }
  }
  return re;
}

/**
 * Compiles one glob pattern (`**`, `*`, `?`, or folder suffix `/`) into a path matcher that covers:
 * - files and subdirectories beneath the pattern,
 * - the protected directory itself (with or without trailing `/`), and
 * - strict literal ancestor directories (e.g. `.github` when `.github/workflows/**` is protected).
 */
function compileGlob(rawPattern) {
  const raw = rawPattern.trim().replaceAll('\\', '/');
  const cleaned = raw.replace(/^\.\//, '').replace(/^\/+/, '');
  const trimmed = cleaned.replace(/\/+$/, '');
  if (!trimmed) return null;
  const folder = raw.endsWith('/');
  const body = folder && !trimmed.endsWith('/**') && trimmed !== '**' ? `${trimmed}/**` : trimmed;
  const hasSlash = body.includes('/');
  const re = compileSegmentRegex(body);
  const regex = hasSlash
    ? new RegExp(`(?:^|/)${re}$`, 'i')
    : new RegExp(`(?:^|/)${re}(?:/.*)?$`, 'i');

  const parts = body.split('/').filter(Boolean);
  while (parts.length > 0 && parts[parts.length - 1] === '**') parts.pop();
  const ancestors = [];
  const prefix = [];
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (parts[i].includes('*') || parts[i].includes('?')) break;
    prefix.push(escapeRegex(parts[i]));
    ancestors.push(new RegExp(`(?:^|/)${prefix.join('/')}$`, 'i'));
  }
  return { raw: raw.replace(/^\.\//, ''), regex, ancestors };
}

function parseProtectedGlobs(setting) {
  const source = typeof setting === 'string' ? setting : DEFAULT_PROTECTED;
  return source
    .split(/[,\n]/)
    .map((entry) => entry.trim())
    .filter(Boolean)
    .slice(0, 64)
    .map(compileGlob)
    .filter(Boolean);
}

function matchProtected(targetPath, globs) {
  const norm = normalizePath(targetPath);
  if (!norm) return null;
  for (const glob of globs) {
    if (glob.regex.test(norm) || glob.ancestors.some((re) => re.test(norm))) {
      return glob.raw;
    }
  }
  return null;
}

function extractBacktick(command, openIdx, inDoubleQuote) {
  let inner = '';
  let j = openIdx + 1;
  while (j < command.length) {
    const ch = command[j];
    if (ch === '\\' && j + 1 < command.length) {
      const nxt = command[j + 1];
      if (nxt === '$' || nxt === '`' || nxt === '\\' || (inDoubleQuote && nxt === '"')) {
        inner += nxt;
      } else {
        inner += `\\${nxt}`;
      }
      j += 2;
    } else if (ch === '`') {
      break;
    } else {
      inner += ch;
      j += 1;
    }
  }
  return { inner, endIdx: j };
}

function extractBalancedParen(command, openIdx) {
  let depth = 1;
  let j = openIdx + 1;
  let quote = null;
  while (j < command.length && depth > 0) {
    const ch = command[j];
    if (quote === "'") {
      if (ch === "'") quote = null;
      j += 1;
    } else if (quote === '"') {
      if (ch === '\\' && j + 1 < command.length) {
        j += 2;
      } else if (ch === '"') {
        quote = null;
        j += 1;
      } else if (ch === '$' && command[j + 1] === '(') {
        const sub = extractBalancedParen(command, j + 1);
        j = sub.endIdx + 1;
      } else if (ch === '`') {
        const sub = extractBacktick(command, j, true);
        j = sub.endIdx + 1;
      } else {
        j += 1;
      }
    } else if (ch === '\\' && j + 1 < command.length) {
      j += 2;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      j += 1;
    } else if (ch === '`') {
      const sub = extractBacktick(command, j, false);
      j = sub.endIdx + 1;
    } else if (ch === '(') {
      depth += 1;
      j += 1;
    } else if (ch === ')') {
      depth -= 1;
      if (depth === 0) break;
      j += 1;
    } else {
      j += 1;
    }
  }
  return { inner: command.slice(openIdx + 1, j), endIdx: j };
}

/**
 * Lightweight shell tokenizer separating simple commands, redirections, and nested subshell /
 * command-substitution / process-substitution bodies for recursive inspection.
 */
function parseShellSegments(command) {
  const segments = [];
  const nested = [];
  let words = [];
  let redirects = [];
  let word = null;
  let pendingRedir = null;
  let piped = false;
  const flushWord = () => {
    if (word === null) return;
    if (pendingRedir) {
      redirects.push({ op: pendingRedir, target: word });
      pendingRedir = null;
    } else {
      words.push(word);
    }
    word = null;
  };
  const endSegment = (nextPiped = false) => {
    flushWord();
    pendingRedir = null;
    if (words.length > 0 || redirects.length > 0) {
      segments.push({ words, redirects, piped });
    }
    words = [];
    redirects = [];
    piped = nextPiped;
  };
  for (let i = 0; i < command.length; i += 1) {
    const c = command[i];
    const next = command[i + 1];
    if (c === '\\' && i + 1 < command.length) {
      word = (word ?? '') + next;
      i += 1;
    } else if (c === "'") {
      const end = command.indexOf("'", i + 1);
      const stop = end === -1 ? command.length : end;
      word = (word ?? '') + command.slice(i + 1, stop);
      i = stop;
    } else if (c === '"') {
      let j = i + 1;
      let text = '';
      while (j < command.length && command[j] !== '"') {
        const ch = command[j];
        if (ch === '\\' && j + 1 < command.length) {
          const nxt = command[j + 1];
          text += nxt === '"' || nxt === '\\' || nxt === '$' || nxt === '`' ? nxt : `\\${nxt}`;
          j += 2;
        } else if (ch === '$' && command[j + 1] === '(') {
          const sub = extractBalancedParen(command, j + 1);
          nested.push(sub.inner);
          text += command.slice(j, sub.endIdx + 1);
          j = sub.endIdx + 1;
        } else if (ch === '`') {
          const sub = extractBacktick(command, j, true);
          nested.push(sub.inner);
          text += sub.inner;
          j = sub.endIdx + 1;
        } else {
          text += ch;
          j += 1;
        }
      }
      word = (word ?? '') + text;
      i = j;
    } else if (c === '$' && next === '(') {
      const sub = extractBalancedParen(command, i + 1);
      nested.push(sub.inner);
      word = (word ?? '') + command.slice(i, sub.endIdx + 1);
      i = sub.endIdx;
    } else if (c === '`') {
      const sub = extractBacktick(command, i, false);
      nested.push(sub.inner);
      word = (word ?? '') + sub.inner;
      i = sub.endIdx;
    } else if ((c === '<' || c === '>') && next === '(') {
      flushWord();
      const sub = extractBalancedParen(command, i + 1);
      nested.push(sub.inner);
      i = sub.endIdx;
    } else if (c === '(' && word === null) {
      endSegment();
      const sub = extractBalancedParen(command, i);
      nested.push(sub.inner);
      i = sub.endIdx;
    } else if (c === ')') {
      endSegment();
    } else if (c === '\n' || c === ';' || c === '|') {
      const isPipe = c === '|' && next !== '|';
      endSegment(isPipe);
      if (c === '|' && (next === '|' || next === '&')) i += 1;
    } else if (c === '&') {
      if (next === '>') {
        flushWord();
        pendingRedir = command[i + 2] === '>' ? '&>>' : '&>';
        i += pendingRedir.length - 1;
      } else {
        endSegment();
        if (next === '&') i += 1;
      }
    } else if (c === '>') {
      if (word !== null && /^\d+$/.test(word) && !pendingRedir) word = null;
      else flushWord();
      if (next === '&') {
        // Descriptor duplication like 2>&1 does not write a file.
        i += 1;
        while (i + 1 < command.length && /[0-9-]/.test(command[i + 1])) i += 1;
      } else if (next === '>' || next === '|') {
        pendingRedir = `>${next}`;
        i += 1;
      } else {
        pendingRedir = '>';
      }
    } else if (c === '<') {
      if (word !== null && /^\d+$/.test(word) && !pendingRedir) word = null;
      else flushWord();
      if (next === '<' && command[i + 2] === '<') {
        pendingRedir = '<<<';
        i += 2;
      } else if (next === '<') {
        pendingRedir = '<<';
        i += 1;
      } else if (next === '&') {
        i += 1;
        while (i + 1 < command.length && /[0-9-]/.test(command[i + 1])) i += 1;
      } else {
        pendingRedir = '<';
      }
    } else if (c === ' ' || c === '\t' || c === '\r') {
      flushWord();
    } else if (c === '#' && word === null) {
      const nl = command.indexOf('\n', i);
      if (nl === -1) break;
      i = nl - 1;
    } else {
      word = (word ?? '') + c;
    }
  }
  endSegment();
  return { segments, nested };
}

const baseName = (word) => word.slice(word.lastIndexOf('/') + 1);

function unwrapCommand(rawWords, nestedOut) {
  let words = rawWords;
  while (words.length > 0 && words[words.length - 1] === '}') {
    words = words.slice(0, -1);
  }
  let idx = 0;
  while (idx < words.length) {
    const w = words[idx];
    const name = baseName(w);
    if (CONTROL_KEYWORDS.has(w) || /^[A-Za-z_]\w*=/.test(w)) {
      idx += 1;
    } else if (WRAPPERS.has(name)) {
      idx += 1;
      const valueFlags = WRAPPER_VALUE_FLAGS[name];
      while (idx < words.length && words[idx].startsWith('-')) {
        const flag = words[idx];
        idx += 1;
        if (flag === '--') break;
        if (valueFlags?.has(flag) && idx < words.length) {
          if (name === 'env' && (flag === '-S' || flag === '--split-string')) {
            nestedOut.push(words[idx]);
          }
          idx += 1;
        }
      }
      if (name === 'timeout' && idx < words.length && /^\d+(?:\.\d+)?[smhd]?$/.test(words[idx])) {
        idx += 1;
      }
    } else {
      break;
    }
  }
  return words.slice(idx);
}

/** Evaluates one unwrapped simple command (`words`) for mutations and candidate target paths. */
function analyzeSimpleCommand(rawWords, redirects, depth, piped = false) {
  let mutating = null;
  const targets = [];
  const extraNested = [];
  const merge = (sub) => {
    if (sub.mutating) mutating ??= sub.mutating;
    targets.push(...sub.targets);
  };

  const words = unwrapCommand(rawWords, extraNested);
  for (const snippet of extraNested) {
    merge(analyzeBash(snippet, depth + 1));
  }
  if (words.length === 0) return { mutating, targets };

  const cmd = baseName(words[0]);
  const args = words.slice(1);
  const operands = args.filter((arg) => arg && !arg.startsWith('-'));

  if (SHELL_MUTATORS.has(cmd)) {
    mutating ??= cmd;
    if (cmd === 'dd') {
      for (const arg of args) if (arg.startsWith('of=')) targets.push(arg.slice(3));
    } else {
      targets.push(...operands);
    }
  } else if (SHELL_RUNNERS.has(cmd)) {
    let script = null;
    let scriptIdx = -1;
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i];
      if (arg === '--') break;
      if (arg === '-o' || arg === '+o') {
        i += 1;
        continue;
      }
      if (arg === '-c' || arg === '--command' || /^-[A-Za-z]*c$/.test(arg)) {
        script = args[i + 1] ?? '';
        scriptIdx = i + 1;
        break;
      }
      if (arg.startsWith('--command=')) {
        script = arg.slice('--command='.length);
        scriptIdx = i;
        break;
      }
      if (!arg.startsWith('-') && !arg.startsWith('+')) break;
    }
    if (script !== null) {
      const sub = analyzeBash(script, depth + 1);
      merge(sub);
      if (sub.mutating && scriptIdx !== -1 && scriptIdx + 2 < args.length) {
        targets.push(...args.slice(scriptIdx + 2));
      }
    }
    for (const redir of redirects) {
      if (redir.op === '<<<' && redir.target) {
        merge(analyzeBash(redir.target, depth + 1));
      }
    }
    if (
      script === null &&
      piped &&
      !args.some(
        (arg) => arg === '-n' || arg === '--noexec' || arg === '--version' || arg === '--help',
      )
    ) {
      mutating ??= `${cmd} stdin`;
    }
  } else if (cmd === 'eval') {
    const expr = (args[0] === '--' ? args.slice(1) : args).join(' ');
    if (expr.trim()) merge(analyzeBash(expr, depth + 1));
  } else if (cmd === 'sed' || cmd === 'gsed' || cmd === 'perl') {
    if (args.some((arg) => /^-[A-Za-z]*i/.test(arg) || arg.startsWith('--in-place'))) {
      mutating ??= `${cmd} -i`;
      targets.push(...operands);
    }
  } else if (cmd === 'find') {
    if (args.includes('-delete')) {
      mutating ??= 'find -delete';
      targets.push(...operands);
    }
    for (let i = 0; i < args.length; i += 1) {
      if (args[i] !== '-exec' && args[i] !== '-execdir') continue;
      const execWords = [];
      for (let j = i + 1; j < args.length; j += 1) {
        if (args[j] === ';' || args[j] === '+') break;
        execWords.push(args[j]);
      }
      if (execWords.length > 0) {
        const sub = analyzeSimpleCommand(execWords, [], depth + 1);
        if (sub.mutating) {
          mutating ??= `find ${args[i]} ${sub.mutating}`;
          for (const a of args) {
            if (a.startsWith('-') || a === '(' || a === '!') break;
            targets.push(a);
          }
          targets.push(...sub.targets);
        }
      }
    }
  } else if (cmd === 'git') {
    let i = 0;
    while (i < args.length && args[i].startsWith('-')) {
      i += /^(?:-C|-c|--git-dir|--work-tree)$/.test(args[i]) ? 2 : 1;
    }
    const sub = args[i] ?? '';
    const rest = args.slice(i + 1);
    const isBranchDelete =
      sub === 'branch' && rest.some((arg) => arg === '-d' || arg === '-D' || arg === '--delete');
    if (GIT_MUTATING_SUBCOMMANDS.has(sub) || isBranchDelete) {
      if (!(sub === 'stash' && (rest[0] === 'list' || rest[0] === 'show'))) {
        mutating ??= `git ${sub}`;
        targets.push(...rest.filter((arg) => arg && !arg.startsWith('-')));
      }
    }
  } else if (PKG_MANAGERS.has(cmd)) {
    const sub = args.find((arg) => !arg.startsWith('-')) ?? '';
    if (PKG_MUTATORS.has(sub)) {
      mutating ??= `${cmd} ${sub}`;
    }
  } else if (cmd === 'python' || cmd === 'python3' || cmd === 'node') {
    const scriptIdx = args.findIndex((arg) => arg === '-c' || arg === '-e');
    if (scriptIdx !== -1) {
      const inline = args[scriptIdx + 1] ?? '';
      if (
        /\b(?:writeFile|appendFile|unlink|rmSync|rmtree|rename|replace|mkdir|chmod|chown|copyfile|open\([^)]*['"][wa])/.test(
          inline,
        )
      ) {
        mutating ??= `${cmd} inline write`;
      }
    }
  }

  return { mutating, targets };
}

/** Inspects a shell command (and nested subshells/substitutions/wrappers) for mutations and target paths. */
function analyzeBash(command, depth = 0) {
  if (depth > MAX_PARSE_DEPTH || typeof command !== 'string' || !command.trim()) {
    return { mutating: null, targets: [] };
  }
  let mutating = null;
  const targets = [];
  let virtualCwd = '';
  const pushTarget = (target) => {
    if (!target) return;
    targets.push(target);
    if (virtualCwd && !target.startsWith('/') && !target.startsWith('~')) {
      targets.push(`${virtualCwd}/${target}`);
    }
  };

  const { segments, nested } = parseShellSegments(command);
  for (const segment of segments) {
    for (const redir of segment.redirects) {
      if (
        (redir.op.startsWith('>') || redir.op.startsWith('&>')) &&
        redir.target &&
        redir.target !== '/dev/null'
      ) {
        mutating ??= `${redir.op} ${redir.target}`;
        pushTarget(redir.target);
      }
    }
    const checkWords = unwrapCommand(segment.words, []);
    if (checkWords.length > 0 && baseName(checkWords[0]) === 'cd') {
      const dir = checkWords.slice(1).find((arg) => !arg.startsWith('-')) ?? '';
      if (!dir || dir === '~' || dir === '-') virtualCwd = '';
      else if (dir.startsWith('/')) virtualCwd = dir;
      else virtualCwd = virtualCwd ? `${virtualCwd}/${dir}` : dir;
      continue;
    }
    const res = analyzeSimpleCommand(segment.words, segment.redirects, depth, segment.piped);
    if (res.mutating) mutating ??= res.mutating;
    for (const target of res.targets) pushTarget(target);
  }
  for (const snippet of nested) {
    const sub = analyzeBash(snippet, depth + 1);
    if (sub.mutating) mutating ??= sub.mutating;
    for (const target of sub.targets) pushTarget(target);
  }
  return { mutating, targets };
}

function isReadOnly(atd) {
  const override = atd.storage.kv.get(READ_ONLY_KEY);
  if (typeof override === 'boolean') return override;
  return atd.settings.get('defaultReadOnly') === true;
}

function readDecision(atd, key, fallback) {
  const value = atd.settings.get(key);
  return value === 'block' || value === 'ask' ? value : fallback;
}

async function syncStatus(atd) {
  const locked = isReadOnly(atd);
  const text = atd.t(locked ? 'status.locked' : 'status.open');
  try {
    await atd.status.set({
      ...(text ? { text: clip(text, 64) } : {}),
      symbol: locked ? 'lock.fill' : 'lock.open',
      command: TOGGLE_COMMAND,
    });
  } catch (error) {
    atd.log.warn('Could not update Write Fence menu bar item:', error);
  }
}

export default definePlugin({
  onStart(atd) {
    void atd.settings
      .ready()
      .then(() => syncStatus(atd))
      .catch((error) => atd.log.warn('Write Fence startup sync failed:', error));
    atd.onEvent((event) => {
      if (event?.kind === 'settings' || event?.kind === 'language') {
        void syncStatus(atd);
      }
    });
  },

  hooks: {
    'tool.before'(call, atd) {
      try {
        const tool = String(call?.tool ?? '');
        const input = call?.input && typeof call.input === 'object' ? call.input : {};
        const locked = isReadOnly(atd);
        const readOnlyDecision = readDecision(atd, 'readOnlyAction', 'block');
        const protectedDecision = readDecision(atd, 'protectedAction', 'ask');
        const globs = parseProtectedGlobs(atd.settings.get('protectedPaths'));

        if (tool === 'write' || tool === 'edit') {
          const target = typeof input.path === 'string' ? input.path : '';
          const matched = target ? matchProtected(target, globs) : null;
          if (locked) {
            const decision = matched && protectedDecision === 'block' ? 'block' : readOnlyDecision;
            return {
              decision,
              reason: clip(
                atd.t('reason.readOnlyFile', { tool, target: clip(target || '?', 120) }),
                REASON_LIMIT,
              ),
            };
          }
          if (matched) {
            return {
              decision: protectedDecision,
              reason: clip(
                atd.t('reason.protectedPath', { target: clip(target, 120), pattern: matched }),
                REASON_LIMIT,
              ),
            };
          }
          return null;
        }

        if (tool === 'bash') {
          const command = typeof input.command === 'string' ? input.command : '';
          if (!command.trim()) return null;
          const { mutating, targets } = analyzeBash(command);
          if (!mutating) return null;
          let matched = null;
          let matchedTarget = '';
          for (const target of targets) {
            const hit = matchProtected(target, globs);
            if (hit) {
              matched = hit;
              matchedTarget = target;
              break;
            }
          }
          if (locked) {
            const decision = matched && protectedDecision === 'block' ? 'block' : readOnlyDecision;
            return {
              decision,
              reason: clip(
                atd.t('reason.readOnlyBash', { hint: clip(mutating, 80) }),
                REASON_LIMIT,
              ),
            };
          }
          if (matched) {
            return {
              decision: protectedDecision,
              reason: clip(
                atd.t('reason.protectedPath', {
                  target: clip(matchedTarget, 120),
                  pattern: matched,
                }),
                REASON_LIMIT,
              ),
            };
          }
          return null;
        }

        if (OWN_READ_TOOLS.has(tool) || !MUTATING_TOOL_RE.test(tool)) return null;

        if (locked) {
          return {
            decision: readOnlyDecision,
            reason: clip(atd.t('reason.readOnlyTool', { tool: clip(tool, 80) }), REASON_LIMIT),
          };
        }
        for (const field of PATH_FIELDS) {
          const value = input[field];
          if (typeof value !== 'string') continue;
          const matched = matchProtected(value, globs);
          if (matched) {
            return {
              decision: protectedDecision,
              reason: clip(
                atd.t('reason.protectedPath', { target: clip(value, 120), pattern: matched }),
                REASON_LIMIT,
              ),
            };
          }
        }
        return null;
      } catch (error) {
        atd.log.error('Write Fence hook error:', error);
        return null;
      }
    },
  },

  commands: {
    async toggleReadOnly(input, atd) {
      const arg = typeof input?.text === 'string' ? input.text.trim().toLowerCase() : '';
      const current = isReadOnly(atd);
      const next =
        arg === 'on' || arg === 'lock' || arg === 'true'
          ? true
          : arg === 'off' || arg === 'unlock' || arg === 'false'
            ? false
            : !current;
      atd.storage.kv.set(READ_ONLY_KEY, next);
      await syncStatus(atd);
      try {
        await atd.notifications.show({
          title: atd.t(next ? 'notice.lockedTitle' : 'notice.openTitle'),
          body: atd.t(next ? 'notice.lockedBody' : 'notice.openBody'),
          tag: 'write-fence-toggle',
        });
      } catch (error) {
        atd.log.warn('Could not show Write Fence notification:', error);
      }
    },
  },
});
