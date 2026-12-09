import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  normalizePlugin,
  type AgentComponent,
  type InstalledPlugin,
  type SubstitutionContext,
} from '@atd/plugin-kit';
import { createNodeFs } from '@atd/plugin-kit/node';
import { mapAgent } from '../dist/plugins/map.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const PLUGINS_ROOT = path.join(REPO_ROOT, 'apps', 'website', 'plugins');

interface MockAtd {
  language: string;
  settings: { get(key: string): unknown; ready(): Promise<void> };
  storage: { kv: { get(key: string): unknown; set(key: string, value: unknown): void } };
  t(key: string, params?: Record<string, unknown>): string;
  log: { warn(...args: unknown[]): void; error(...args: unknown[]): void };
  status: { set(value: unknown): Promise<void> };
  notifications: { show(value: unknown): Promise<void> };
}

interface RuntimePluginModule {
  default: {
    hooks?: Record<string, (payload: unknown, atd: MockAtd) => unknown>;
    commands?: Record<string, (input: unknown, atd: MockAtd) => Promise<void>>;
  };
}

function createMockAtd(
  settings: Record<string, unknown>,
  kv: Record<string, unknown> = {},
): MockAtd {
  const store = new Map<string, unknown>(Object.entries(kv));
  return {
    language: 'en',
    settings: {
      get: (key) => settings[key],
      ready: async () => {},
    },
    storage: {
      kv: {
        get: (key) => store.get(key),
        set: (key, value) => {
          store.set(key, value);
        },
      },
    },
    t: (key, params) => (params ? `${key}:${JSON.stringify(params)}` : key),
    log: { warn: () => {}, error: () => {} },
    status: { set: async () => {} },
    notifications: { show: async () => {} },
  };
}

function asInstalled(
  id: string,
  plugin: Awaited<ReturnType<typeof normalizePlugin>>,
): InstalledPlugin {
  return {
    id,
    revision: '0123456789abcdef',
    source: { kind: 'local', path: `/virtual/${id}` },
    resolved: {},
    fingerprint: { permissionsHash: '0'.repeat(64), executables: [], content: {} },
    history: [],
    installedAt: '2026-12-09T00:00:00Z',
    updatedAt: '2026-12-09T00:00:00Z',
    plugin,
  };
}

function subCtx(root: string): SubstitutionContext {
  return { root, data: root, config: {}, sensitive: new Set(), env: {} };
}

test('normalizePlugin + mapAgent maps research-rigor-kit fetch_content and empty tools to null', async () => {
  const bundleDir = path.join(PLUGINS_ROOT, 'research-rigor-kit', 'bundle');
  const normalized = await normalizePlugin(createNodeFs(bundleDir), {
    fallbackName: 'research-rigor-kit',
  });
  assert.equal(normalized.format, 'agent-plugins');
  assert.deepEqual(
    normalized.diagnostics.filter((d) => d.level !== 'info'),
    [],
  );

  const agents = normalized.components.filter(
    (component): component is AgentComponent => component.kind === 'agent',
  );
  assert.equal(agents.length, 2);

  const installed = asInstalled('research-rigor-kit', normalized);
  const ctx = subCtx(bundleDir);
  const mapped = new Map(agents.map((agent) => [agent.name, mapAgent(installed, agent, ctx)]));

  const citation = mapped.get('citation-auditor');
  assert.ok(citation);
  assert.equal(citation.name, 'research-rigor-kit:citation-auditor');
  assert.deepEqual(citation.tools, ['read', 'grep', 'find', 'ls', 'web_search', 'fetch_content']);

  const methodology = mapped.get('methodology-reviewer');
  assert.ok(methodology);
  assert.equal(methodology.name, 'research-rigor-kit:methodology-reviewer');
  assert.deepEqual(methodology.tools, ['read', 'grep', 'find', 'ls']);

  // An agent omitting `tools` normalizes to `tools: []` and maps to `tools: null` (inherit ceiling).
  const dir = await mkdtemp(path.join(tmpdir(), 'plg-agent-default-'));
  try {
    await mkdir(path.join(dir, 'agents'), { recursive: true });
    await writeFile(path.join(dir, 'agents', 'reviewer.md'), 'Review carefully.\n', 'utf8');
    await writeFile(
      path.join(dir, 'plugin.json'),
      JSON.stringify({
        $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
        name: 'agent-default-test',
        version: '1.0.0',
        extensions: {
          'best.atd': {
            engines: { atd: '^1.1.0' },
            contributes: {
              agents: [
                {
                  name: 'reviewer',
                  description: 'Reviews work with inherited tools.',
                  file: 'agents/reviewer.md',
                },
              ],
            },
          },
        },
      }),
      'utf8',
    );
    const defaultNorm = await normalizePlugin(createNodeFs(dir), {
      fallbackName: 'agent-default-test',
    });
    const [agent] = defaultNorm.components.filter(
      (component): component is AgentComponent => component.kind === 'agent',
    );
    assert.ok(agent);
    assert.deepEqual(agent.tools, []);
    const defaultMapped = mapAgent(
      asInstalled('agent-default-test', defaultNorm),
      agent,
      subCtx(dir),
    );
    assert.equal(defaultMapped.tools, null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('design-token-studio standalone panel uses external script and declares clipboard.write', async () => {
  const bundleDir = path.join(PLUGINS_ROOT, 'design-token-studio', 'bundle');
  const normalized = await normalizePlugin(createNodeFs(bundleDir), {
    fallbackName: 'design-token-studio',
  });
  assert.deepEqual(
    normalized.diagnostics.filter((d) => d.level !== 'info'),
    [],
  );
  assert.ok(
    normalized.atd?.permissions.capabilities.some((cap) => cap.op === 'clipboard.write'),
    'must declare clipboard.write capability',
  );
  const htmlPath = path.join(bundleDir, 'best.atd', 'surfaces', 'token-studio.html');
  const jsPath = path.join(bundleDir, 'best.atd', 'surfaces', 'token-studio.js');
  assert.equal(existsSync(jsPath), true);
  const html = readFileSync(htmlPath, 'utf8');
  assert.match(html, /<script\s+src="\.\/token-studio\.js"\s+defer><\/script>/);
  const scriptTags = [...html.matchAll(/<\s*script\b([^>]*)>/gi)];
  assert.equal(scriptTags.length, 1);
  assert.match(scriptTags[0]?.[1] ?? '', /\bsrc=/i);
});

test('write-fence blocks subshells, substitutions, wrappers, and protected dirs/ancestors while allowing read-only commands', async () => {
  const modPath = path.join(PLUGINS_ROOT, 'write-fence', 'bundle', 'runtime', 'index.mjs');
  const mod = (await import(pathToFileURL(modPath).href)) as RuntimePluginModule;
  const plugin = mod.default;
  assert.equal(Reflect.get(plugin, Symbol.for('atd.definePlugin')), true);
  const toolBefore = plugin.hooks?.['tool.before'];
  assert.ok(toolBefore);

  // 1. Read-Only Mode locked: block every bypass vector, allow benign read-only commands.
  const lockedAtd = createMockAtd({ defaultReadOnly: true, readOnlyAction: 'block' });
  const bypasses = [
    '(rm -rf src/index.ts)',
    'echo $(rm -rf src/index.ts)',
    'echo "$(rm -rf src/index.ts)"',
    'echo `rm -rf src/index.ts`',
    'cat <(rm -rf src/index.ts)',
    'tee >(rm -rf src/index.ts)',
    'bash -c "rm -rf src/index.ts"',
    "sh -eu -c 'rm -rf src/index.ts'",
    'zsh -lc "rm -rf src/index.ts"',
    'env -u PATH FOO=1 bash -c "rm -rf src/index.ts"',
    'eval "rm -rf src/index.ts"',
    'echo src/index.ts | xargs -I {} rm -f {}',
    'echo "rm -rf src/index.ts" | sh',
    'bash <<< "rm -rf src/index.ts"',
    'if true; then rm -rf src/index.ts; fi',
    '{ rm -rf src/index.ts; }',
  ];
  for (const command of bypasses) {
    const res = toolBefore({ tool: 'bash', input: { command } }, lockedAtd) as {
      decision?: string;
    } | null;
    assert.equal(res?.decision, 'block', `expected block in Read-Only Mode for: ${command}`);
  }

  const benign = [
    'git status',
    'git diff HEAD~1',
    'ls -la',
    'cat README.md',
    'echo "$(git rev-parse --short HEAD)"',
    'bash -c "git status && ls -la"',
    'find . \\( -name "*.ts" -o -name "*.tsx" \\)',
    'cat README.md 2>/dev/null',
  ];
  for (const command of benign) {
    assert.equal(
      toolBefore({ tool: 'bash', input: { command } }, lockedAtd),
      null,
      `expected read-only command to pass: ${command}`,
    );
  }

  // 2. Read-Only Mode off: guard protected dirs, files beneath them, and ancestor dirs.
  const openAtd = createMockAtd({ defaultReadOnly: false, protectedAction: 'ask' });
  const protectedHits = [
    'rm -rf migrations',
    'rm -rf migrations/',
    'rm -rf migrations/001.sql',
    'mv infra infra.bak',
    'rm -rf .github/workflows',
    'rm -rf .github/workflows/',
    'rm -rf .github',
    'mv .github .github.bak',
    'bash -c "rm -rf migrations"',
    '(cd .github && rm -rf workflows)',
    'find migrations -exec rm -rf {} +',
  ];
  for (const command of protectedHits) {
    const res = toolBefore({ tool: 'bash', input: { command } }, openAtd) as {
      decision?: string;
    } | null;
    assert.equal(res?.decision, 'ask', `expected protected-path ask for: ${command}`);
  }

  const slashGlobAtd = createMockAtd({
    defaultReadOnly: false,
    protectedAction: 'block',
    protectedPaths: 'migrations/',
  });
  for (const command of ['rm -rf migrations', 'rm -rf migrations/', 'rm -rf migrations/001.sql']) {
    const res = toolBefore({ tool: 'bash', input: { command } }, slashGlobAtd) as {
      decision?: string;
    } | null;
    assert.equal(res?.decision, 'block', `expected trailing-slash glob block for: ${command}`);
  }

  // Sibling/unrelated paths stay allowed when Read-Only Mode is off.
  assert.equal(
    toolBefore({ tool: 'bash', input: { command: 'rm -rf src/tmp.ts' } }, openAtd),
    null,
  );
  assert.equal(
    toolBefore({ tool: 'bash', input: { command: 'rm -rf migrations-backup' } }, openAtd),
    null,
  );
  assert.equal(toolBefore({ tool: 'bash', input: { command: 'git add .' } }, openAtd), null);
  assert.equal(toolBefore({ tool: 'write', input: { path: '.github/CODEOWNERS' } }, openAtd), null);
});

test('pii-shield redacts, warns, and passes >65KB output untouched when all toggles are off', async () => {
  const modPath = path.join(PLUGINS_ROOT, 'pii-shield', 'bundle', 'runtime', 'index.mjs');
  const mod = (await import(pathToFileURL(modPath).href)) as RuntimePluginModule;
  const plugin = mod.default;
  assert.equal(Reflect.get(plugin, Symbol.for('atd.definePlugin')), true);
  const inputTransform = plugin.hooks?.['input.transform'];
  const toolAfter = plugin.hooks?.['tool.after'];
  assert.ok(inputTransform && toolAfter);

  // Redact mode masks real PII while ignoring example.com.
  const redactAtd = createMockAtd({ mode: 'redact' });
  const maskedPrompt = inputTransform(
    { text: 'Contact alice@acme.org or bob@example.com, SSN 123-45-6789' },
    redactAtd,
  ) as { text?: string } | null;
  assert.ok(maskedPrompt?.text);
  assert.match(maskedPrompt.text, /\[redacted: email\]/);
  assert.match(maskedPrompt.text, /bob@example\.com/);
  assert.match(maskedPrompt.text, /\[redacted: ssn\]/);

  const maskedTool = toolAfter({ content: 'Customer email: carol@company.io' }, redactAtd) as {
    content?: string;
    note?: string;
  } | null;
  assert.equal(maskedTool?.content, 'Customer email: [redacted: email]');
  assert.ok(maskedTool?.note);

  // Warn mode pauses prompt and attaches note without altering tool output.
  const warnAtd = createMockAtd({ mode: 'warn' });
  const warnPrompt = inputTransform({ text: 'Email dave@company.io' }, warnAtd) as {
    handled?: boolean;
    reply?: string;
  } | null;
  assert.equal(warnPrompt?.handled, true);
  assert.ok(warnPrompt?.reply);
  const warnTool = toolAfter({ content: 'Email dave@company.io' }, warnAtd) as {
    content?: string;
    note?: string;
  } | null;
  assert.equal(warnTool?.content, undefined);
  assert.ok(warnTool?.note);

  // All 5 detect* toggles disabled: short-circuits without truncating >65,536-char outputs.
  const disabledAtd = createMockAtd({
    mode: 'redact',
    detectEmail: false,
    detectPhone: false,
    detectCard: false,
    detectSsn: false,
    detectIban: false,
  });
  const huge = `${'x'.repeat(70_000)}\nalice@acme.org`;
  assert.equal(toolAfter({ content: huge, truncated: false }, disabledAtd), null);
  assert.equal(toolAfter({ content: huge, truncated: true }, disabledAtd), null);
  assert.equal(inputTransform({ text: 'alice@acme.org 123-45-6789' }, disabledAtd), null);

  // With at least one detector enabled, >65,536-char output in redact mode still cuts cleanly.
  const cutRes = toolAfter({ content: 'a'.repeat(70_000) }, redactAtd) as {
    content?: string;
  } | null;
  assert.ok(cutRes?.content);
  assert.ok(cutRes.content.length <= 65_536);
  assert.match(cutRes.content, /\[PII Shield: remaining output was omitted/);
});
