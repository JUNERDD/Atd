import type { Static } from 'typebox';
import type { HookDeclaration } from '../model/atd.js';
import { addComponent, report } from './context.js';
import { readClosedList } from './closed.js';
import {
  RawAgentSchema,
  RawHookSchema,
  RawInstructionSchema,
  RawPresetSchema,
  RawRuleSchema,
  RawThemeSchema,
} from './atd-raw.js';
import {
  bundleObject,
  bundleText,
  MANIFEST,
  requireRuntime,
  skip,
  type AtdState,
} from './atd-state.js';

/** Instruction text is model-visible; larger texts belong in a skill. */
const MAX_INSTRUCTION_LENGTH = 32768;
/** Subagent system prompt ceiling matching `AgentComponentSchema`. */
const MAX_AGENT_PROMPT_LENGTH = 200000;

export async function loadAgents(state: AtdState, value: unknown, at: string): Promise<void> {
  for (const raw of readClosedList(state.ctx, RawAgentSchema, value, at, MANIFEST)) {
    const item = { kind: 'agent', name: raw.name } as const;
    if (raw.description.trim() === '') {
      skip(state, item, 'its description is empty.');
      continue;
    }
    const file = await bundleText(state, raw.file, `${at} "${raw.name}"`);
    if (file === null) continue;
    const body = file.text.trim();
    if (body === '') {
      skip(state, item, 'its file is empty.', file.path);
      continue;
    }
    if (body.length > MAX_AGENT_PROMPT_LENGTH) {
      skip(
        state,
        item,
        `its prompt is longer than ${MAX_AGENT_PROMPT_LENGTH} characters.`,
        file.path,
      );
      continue;
    }
    addComponent(
      state.ctx,
      {
        ...item,
        description: raw.description,
        tools: raw.tools ?? [],
        ...(raw.model === undefined ? {} : { model: raw.model }),
        prompt: body,
        source: file.path,
      },
      file.path,
    );
  }
}

export async function loadInstructions(state: AtdState, value: unknown, at: string): Promise<void> {
  for (const raw of readClosedList(state.ctx, RawInstructionSchema, value, at, MANIFEST)) {
    const item = { kind: 'instruction', name: raw.name } as const;
    const file = await bundleText(state, raw.file, `${at} "${raw.name}"`);
    if (file === null) continue;
    const body = file.text.trim();
    if (body === '') {
      skip(state, item, 'its file is empty.', file.path);
      continue;
    }
    if (body.length > MAX_INSTRUCTION_LENGTH) {
      skip(state, item, `its text is longer than ${MAX_INSTRUCTION_LENGTH} characters.`, file.path);
      continue;
    }
    addComponent(
      state.ctx,
      {
        ...item,
        ...(raw.description === undefined ? {} : { description: raw.description }),
        text: body,
        source: file.path,
      },
      file.path,
    );
  }
}

/** Why a rule's patterns do not compile (JavaScript `RegExp` sources, no flags), or null. */
function matchProblem(match: Readonly<Record<string, string>>): string | null {
  for (const [field, source] of Object.entries(match)) {
    try {
      new RegExp(source);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return `match "${field}" is not a valid regular expression (${reason}).`;
    }
  }
  return null;
}

export function loadRules(state: AtdState, value: unknown, at: string): void {
  for (const raw of readClosedList(state.ctx, RawRuleSchema, value, at, MANIFEST)) {
    const item = { kind: 'rule', name: raw.name } as const;
    const problem = matchProblem(raw.match);
    if (problem !== null) {
      skip(state, item, problem);
      continue;
    }
    addComponent(
      state.ctx,
      {
        ...item,
        tool: raw.tool,
        match: raw.match,
        effect: raw.effect,
        ...(raw.reason === undefined ? {} : { reason: raw.reason }),
        source: MANIFEST,
      },
      MANIFEST,
    );
  }
}

export async function loadThemes(state: AtdState, value: unknown, at: string): Promise<void> {
  for (const raw of readClosedList(state.ctx, RawThemeSchema, value, at, MANIFEST)) {
    const file = await bundleObject(state, raw.file, `${at} "${raw.name}"`);
    if (file === null) continue;
    addComponent(
      state.ctx,
      {
        kind: 'theme',
        name: raw.name,
        title: raw.title,
        definition: file.value,
        source: file.path,
      },
      file.path,
    );
  }
}

export function loadPresets(state: AtdState, value: unknown, at: string): void {
  for (const raw of readClosedList(state.ctx, RawPresetSchema, value, at, MANIFEST)) {
    addComponent(state.ctx, { kind: 'preset', ...raw, source: MANIFEST }, MANIFEST);
  }
}

/** `tool.before` + `policy` → `tool-before-policy`. */
export function hookItemName(declaration: Pick<HookDeclaration, 'event' | 'mode'>): string {
  return `${declaration.event.replace(/\./g, '-')}-${declaration.mode}`;
}

function sortedUnique<T extends string>(values: readonly T[]): T[] {
  return [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function normalizeHook(raw: Static<typeof RawHookSchema>): HookDeclaration {
  return {
    event: raw.event,
    mode: raw.mode,
    priority: raw.priority ?? 0,
    ...(raw.scopes === undefined ? {} : { scopes: sortedUnique(raw.scopes) }),
    volatile: raw.volatile ?? false,
  };
}

/**
 * Hook declarations from `permissions.hooks`, defaults filled in and sorted by event then mode.
 * Each one also becomes a `hook` item. A repeated event and mode, or a hook without a runtime to
 * handle it, is skipped and left out of the permissions too.
 */
export function loadHooks(state: AtdState, value: unknown, at: string): HookDeclaration[] {
  const declarations: HookDeclaration[] = [];
  for (const raw of readClosedList(state.ctx, RawHookSchema, value, at, MANIFEST)) {
    const declaration = normalizeHook(raw);
    const name = hookItemName(declaration);
    const item = { kind: 'hook', name } as const;
    if (declarations.some((existing) => hookItemName(existing) === name)) {
      report(
        state.ctx,
        'warning',
        'duplicate',
        `Hook "${raw.event}" (${raw.mode}) is declared twice; the later one is skipped.`,
        {
          path: MANIFEST,
          component: item,
        },
      );
      continue;
    }
    if (!requireRuntime(state, item)) continue;
    declarations.push(declaration);
    addComponent(state.ctx, { ...item, ...declaration, source: MANIFEST }, MANIFEST);
  }
  return declarations.sort((a, b) =>
    a.event === b.event ? (a.mode < b.mode ? -1 : 1) : a.event < b.event ? -1 : 1,
  );
}
