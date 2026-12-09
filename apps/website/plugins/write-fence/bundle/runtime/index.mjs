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
]);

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

/** Compiles one glob pattern (`**`, `*`, `?`, or folder suffix `/`) into a path matcher. */
function compileGlob(rawPattern) {
  const raw = rawPattern.trim().replaceAll('\\', '/').replace(/^\.\//, '');
  if (!raw) return null;
  const folder = raw.endsWith('/');
  const body = folder ? `${raw.replace(/\/+$/, '')}/**` : raw;
  const hasSlash = body.includes('/');
  let re = '';
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (ch === '*' && body[i + 1] === '*') {
      if (body[i + 2] === '/') {
        re += '(?:.*/)?';
        i += 2;
      } else {
        re += '.*';
        i += 1;
      }
    } else if (ch === '*') {
      re += '[^/]*';
    } else if (ch === '?') {
      re += '[^/]';
    } else {
      re += escapeRegex(ch);
    }
  }
  const regex = hasSlash
    ? new RegExp(`(?:^|/)${re}$`, 'i')
    : new RegExp(`(?:^|/)${re}(?:/.*)?$`, 'i');
  return { raw, regex };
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
    if (glob.regex.test(norm)) return glob.raw;
  }
  return null;
}

/** Lightweight shell tokenizer separating simple commands and write redirections. */
function parseShellSegments(command) {
  const segments = [];
  let words = [];
  let redirects = [];
  let word = null;
  let pendingRedir = null;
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
  const endSegment = () => {
    flushWord();
    pendingRedir = null;
    if (words.length > 0 || redirects.length > 0) {
      segments.push({ words, redirects });
    }
    words = [];
    redirects = [];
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
        if (command[j] === '\\' && j + 1 < command.length) {
          text += command[j + 1];
          j += 2;
        } else {
          text += command[j];
          j += 1;
        }
      }
      word = (word ?? '') + text;
      i = j;
    } else if (c === '\n' || c === ';' || c === '|') {
      endSegment();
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
  return segments;
}

const baseName = (word) => word.slice(word.lastIndexOf('/') + 1);

function unwrapCommand(words) {
  let idx = 0;
  while (idx < words.length) {
    const w = words[idx];
    const name = baseName(w);
    if (/^[A-Za-z_]\w*=/.test(w)) {
      idx += 1;
    } else if (WRAPPERS.has(name)) {
      idx += 1;
      while (idx < words.length && words[idx].startsWith('-')) idx += 1;
    } else {
      break;
    }
  }
  return words.slice(idx);
}

/** Inspects a shell command for mutating actions and candidate target paths. */
function analyzeBash(command) {
  let mutating = null;
  const targets = [];
  for (const segment of parseShellSegments(command)) {
    for (const redir of segment.redirects) {
      if (redir.target && redir.target !== '/dev/null') {
        mutating ??= `${redir.op} ${redir.target}`;
        targets.push(redir.target);
      }
    }
    const words = unwrapCommand(segment.words);
    if (words.length === 0) continue;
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
        if (/\b(?:writeFile|appendFile|unlink|rmSync|mkdir|open\([^)]*['"][wa])/.test(inline)) {
          mutating ??= `${cmd} inline write`;
        }
      }
    }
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
