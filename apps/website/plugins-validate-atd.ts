import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pluginPermissions, type CommandComponent, type NormalizedPlugin } from '@atd/plugin-kit';

/**
 * Build-time validation of Atd extension (`best.atd`) hooks, instructions, prompt commands,
 * automations, subagent tool allowlists, and standalone surface CSP compliance. Mirrors the
 * runtime host contracts so invalid catalog bundles fail the website build instead of being
 * silently dropped, truncated, or blocked by CSP after install:
 * - Hook specs: `packages/agent-contracts/src/plugin-hooks.ts` (`PLUGIN_HOOK_EVENT_SPECS`)
 * - Instruction byte cap: `apps/agent-service/src/plugins/instructions-section.ts` (`8192`)
 * - Prompt command rendering & selection placements: `apps/agent-service/src/plugins/map-commands.ts`
 *   and `apps/agent-service/src/plugins/contributions/placements.ts`
 * - Automation trigger/action rules: `apps/agent-service/src/plugins/automations.ts`
 * - Subagent tool names: `apps/agent-service/src/plugins/map.ts` (`TOOL_NAMES`)
 * - Standalone surface CSP (`script-src 'self'`): `apps/macos/Sources/AICore/UserApps/UserAppContentPolicy.swift`
 */

type FailFn = (slug: string, message: string) => never;

interface HookEventSpec {
  mode: 'policy' | 'observe';
  trustedOnly?: true;
}

const HOOK_EVENT_SPECS: Readonly<Record<string, HookEventSpec>> = {
  'prompt.compose': { mode: 'policy' },
  'input.transform': { mode: 'policy' },
  'context.inject': { mode: 'policy' },
  'context.rewrite': { mode: 'policy', trustedOnly: true },
  'tool.before': { mode: 'policy' },
  'tool.after': { mode: 'policy' },
  'turn.end': { mode: 'observe' },
  'compact.before': { mode: 'policy' },
  'run.end': { mode: 'observe' },
  'model.select': { mode: 'observe' },
};

const MAX_PLUGIN_INSTRUCTION_BYTES = 8192;
const MAX_COMMAND_PROMPT_CHARS = 20000;
const MAX_AUTOMATION_ACTION_CHARS = 20000;
const SELECTION_PLACEMENTS = new Set(['selectionToolbar', 'screenshotText']);
const SUPPORTED_AUTOMATION_TRIGGERS = new Set(['schedule', 'idle']);
const STANDALONE_SURFACE_TYPES = new Set(['window', 'panel']);
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;
const SCRIPT_OPEN_TAG_RE = /<\s*script\b([^>]*)>/gi;
const SCRIPT_SRC_ATTR_RE = /\bsrc\s*=\s*(?:"[^"]+"|'[^']+'|[^\s"'=<>`]+)/i;
/** Mirrors `TOOL_NAMES` in `apps/agent-service/src/plugins/map.ts`. */
const AGENT_TOOL_NAMES = new Set([
  'read',
  'grep',
  'glob',
  'find',
  'ls',
  'write',
  'edit',
  'multiedit',
  'notebookedit',
  'bash',
  'command',
  'websearch',
  'web_search',
  'webfetch',
  'fetch_content',
]);

function validateHooks(slug: string, plugin: NormalizedPlugin, fail: FailFn): void {
  const hooks = [
    ...pluginPermissions(plugin).hooks.map((hook) => ({ event: hook.event, mode: hook.mode })),
    ...plugin.components.flatMap((component) =>
      component.kind === 'hook' ? [{ event: component.event, mode: component.mode }] : [],
    ),
  ];
  const seen = new Set<string>();
  for (const hook of hooks) {
    const key = `${hook.event}:${hook.mode}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const spec = Object.hasOwn(HOOK_EVENT_SPECS, hook.event)
      ? HOOK_EVENT_SPECS[hook.event]
      : undefined;
    if (!spec) {
      fail(slug, `hook "${hook.event}" is not a supported Atd hook event.`);
    }
    if (spec.trustedOnly) {
      fail(
        slug,
        `hook "${hook.event}" requires the trusted runtime tier, which is unavailable to catalog plugins.`,
      );
    }
    if (spec.mode !== hook.mode) {
      fail(slug, `hook "${hook.event}" must declare mode "${spec.mode}" (got "${hook.mode}").`);
    }
  }
}

function validateInstructions(slug: string, plugin: NormalizedPlugin, fail: FailFn): void {
  const texts = plugin.components.flatMap((component) =>
    component.kind === 'instruction' ? [component.text] : [],
  );
  if (texts.length === 0) return;
  const totalBytes = Buffer.byteLength(texts.join('\n\n'), 'utf8');
  if (totalBytes > MAX_PLUGIN_INSTRUCTION_BYTES) {
    fail(
      slug,
      `instructions total ${totalBytes} UTF-8 bytes, exceeding the ${MAX_PLUGIN_INSTRUCTION_BYTES}-byte limit.`,
    );
  }
}

function validatePromptCommand(slug: string, command: CommandComponent, fail: FailFn): void {
  let rendered = '';
  let hasArguments = false;
  for (const segment of command.segments) {
    if (segment.type === 'text') {
      if (segment.text.includes('{{')) {
        fail(
          slug,
          `prompt command "${command.name}" contains literal "{{", which command templates cannot keep.`,
        );
      }
      rendered += segment.text;
    } else if (segment.type === 'arguments') {
      hasArguments = true;
      rendered += '{{input}}';
    } else if (segment.type === 'argument') {
      rendered += `{{argument.arg${segment.index}}}`;
    } else {
      rendered += `{{argument.${segment.name}}}`;
    }
  }
  const body = rendered.trim();
  if (!body) {
    fail(slug, `prompt command "${command.name}" has an empty prompt body.`);
  }
  if (body.length > MAX_COMMAND_PROMPT_CHARS) {
    fail(
      slug,
      `prompt command "${command.name}" is ${body.length} characters, exceeding the ${MAX_COMMAND_PROMPT_CHARS}-character limit.`,
    );
  }
  for (const placement of command.placements) {
    if (SELECTION_PLACEMENTS.has(placement) && !hasArguments) {
      fail(
        slug,
        `prompt command "${command.name}" declares placement "${placement}" without $ARGUMENTS.`,
      );
    }
  }
}

function validateAutomations(
  slug: string,
  plugin: NormalizedPlugin,
  commands: ReadonlyMap<string, CommandComponent>,
  fail: FailFn,
): void {
  for (const component of plugin.components) {
    if (component.kind !== 'automation') continue;
    const triggerKind = component.trigger.kind;
    if (typeof triggerKind !== 'string' || !SUPPORTED_AUTOMATION_TRIGGERS.has(triggerKind)) {
      fail(
        slug,
        `automation "${component.name}" uses unsupported trigger "${String(triggerKind)}" (only "schedule" and "idle" are supported).`,
      );
    }
    if (component.action.kind === 'prompt') {
      if (component.action.prompt.length > MAX_AUTOMATION_ACTION_CHARS) {
        fail(
          slug,
          `automation "${component.name}" prompt exceeds ${MAX_AUTOMATION_ACTION_CHARS} characters.`,
        );
      }
      continue;
    }
    const target = commands.get(component.action.command);
    if (!target) {
      fail(
        slug,
        `automation "${component.name}" references unknown command "${component.action.command}".`,
      );
    }
    if (target.handler.kind !== 'prompt') {
      fail(
        slug,
        `automation "${component.name}" references non-prompt command "${component.action.command}" (handler "${target.handler.kind}").`,
      );
    }
    if ((component.action.input?.length ?? 0) > MAX_AUTOMATION_ACTION_CHARS) {
      fail(
        slug,
        `automation "${component.name}" command input exceeds ${MAX_AUTOMATION_ACTION_CHARS} characters.`,
      );
    }
  }
}

function validateAgentTools(slug: string, plugin: NormalizedPlugin, fail: FailFn): void {
  for (const component of plugin.components) {
    if (component.kind !== 'agent') continue;
    for (const tool of component.tools) {
      const key = tool
        .trim()
        .replace(/\(.*\)$/s, '')
        .toLowerCase();
      if (!AGENT_TOOL_NAMES.has(key)) {
        fail(
          slug,
          `agent "${component.name}" declares unknown tool "${tool}" (not mapped by Atd's subagent tool table).`,
        );
      }
    }
  }
}

function validateStandaloneSurfaces(
  slug: string,
  plugin: NormalizedPlugin,
  bundleDir: string,
  fail: FailFn,
): void {
  for (const component of plugin.components) {
    if (component.kind !== 'surface' || !STANDALONE_SURFACE_TYPES.has(component.type)) continue;
    const html = readFileSync(join(bundleDir, component.document), 'utf8').replace(
      HTML_COMMENT_RE,
      '',
    );
    for (const match of html.matchAll(SCRIPT_OPEN_TAG_RE)) {
      const attrs = match[1] ?? '';
      if (!SCRIPT_SRC_ATTR_RE.test(attrs)) {
        fail(
          slug,
          `standalone ${component.type} surface "${component.name}" (${component.document}) contains an inline <script> tag; standalone surfaces run under "script-src 'self'" and must load scripts via external <script src="..."> files.`,
        );
      }
    }
  }
}

/** Validates `best.atd` hooks, instruction budget, prompt commands, automations, agents, and standalone surfaces. */
export function validateAtdBundleWith(
  slug: string,
  plugin: NormalizedPlugin,
  bundleDir: string,
  fail: FailFn,
): void {
  validateHooks(slug, plugin, fail);
  validateInstructions(slug, plugin, fail);
  validateAgentTools(slug, plugin, fail);
  validateStandaloneSurfaces(slug, plugin, bundleDir, fail);
  const commands = new Map<string, CommandComponent>();
  for (const component of plugin.components) {
    if (component.kind !== 'command') continue;
    commands.set(component.name, component);
    if (component.handler.kind === 'prompt') {
      validatePromptCommand(slug, component, fail);
    }
  }
  validateAutomations(slug, plugin, commands, fail);
}
