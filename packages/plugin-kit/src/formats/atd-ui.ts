import type { Static } from 'typebox';
import type { SurfaceComponent } from '../model/atd-components.js';
import type { CommandHandler, CommandSegment } from '../model/components.js';
import { addComponent, isTaken } from './context.js';
import { readClosedList } from './closed.js';
import { parseCommandTemplate } from './command-template.js';
import {
  RawAutomationSchema,
  RawCommandSchema,
  RawStatusItemSchema,
  RawSurfaceSchema,
  RawToolSchema,
  RawTriggerSchema,
  RawViewSchema,
} from './atd-raw.js';
import {
  bundleFile,
  bundleObject,
  bundleText,
  MANIFEST,
  requireRuntime,
  skip,
  type AtdState,
} from './atd-state.js';

/**
 * Loaders for the Atd contributions that reference each other. They run in dependency order
 * (surfaces and views, then tools and commands, then status items, automations and triggers), so
 * a reference is checked against items that already loaded.
 */

/** Surfaces a command may open by itself; the others are shown by their own host owner. */
const OPENABLE_SURFACES: ReadonlySet<SurfaceComponent['type']> = new Set([
  'window',
  'panel',
  'overlay',
]);

function surfaceNamed(state: AtdState, name: string): SurfaceComponent | undefined {
  return state.ctx.components.find(
    (component): component is SurfaceComponent =>
      component.kind === 'surface' && component.name === name,
  );
}

/** An optional plugin file: its path, undefined when absent, or null when it is unusable. */
async function optionalFile(
  state: AtdState,
  raw: string | undefined,
  at: string,
): Promise<string | undefined | null> {
  return raw === undefined ? undefined : bundleFile(state, raw, at);
}

export async function loadSurfaces(state: AtdState, value: unknown, at: string): Promise<void> {
  for (const raw of readClosedList(state.ctx, RawSurfaceSchema, value, at, MANIFEST)) {
    const document = await bundleFile(state, raw.document, `${at} "${raw.name}"`);
    if (document === null) continue;
    addComponent(
      state.ctx,
      {
        kind: 'surface',
        name: raw.name,
        type: raw.kind,
        document,
        ...(raw.title === undefined ? {} : { title: raw.title }),
        source: MANIFEST,
      },
      MANIFEST,
    );
  }
}

export async function loadViews(state: AtdState, value: unknown, at: string): Promise<void> {
  for (const raw of readClosedList(state.ctx, RawViewSchema, value, at, MANIFEST)) {
    const icon = await optionalFile(state, raw.icon, `${at} "${raw.name}" icon`);
    if (icon === null) continue;
    addComponent(
      state.ctx,
      {
        kind: 'view',
        name: raw.name,
        title: raw.title,
        ...(raw.description === undefined ? {} : { description: raw.description }),
        ...(icon === undefined ? {} : { icon }),
        source: MANIFEST,
      },
      MANIFEST,
    );
  }
}

export async function loadTools(state: AtdState, value: unknown, at: string): Promise<void> {
  for (const raw of readClosedList(state.ctx, RawToolSchema, value, at, MANIFEST)) {
    const item = { kind: 'tool', name: raw.name } as const;
    if (!requireRuntime(state, item)) continue;
    if (raw.renderer !== undefined && surfaceNamed(state, raw.renderer)?.type !== 'toolRenderer') {
      skip(state, item, `renderer "${raw.renderer}" is not a toolRenderer surface of this plugin.`);
      continue;
    }
    const parameters =
      typeof raw.parameters === 'string'
        ? await bundleObject(state, raw.parameters, `${at} "${raw.name}" parameters`)
        : { path: MANIFEST, value: raw.parameters };
    if (parameters === null) continue;
    addComponent(
      state.ctx,
      {
        ...item,
        ...(raw.title === undefined ? {} : { title: raw.title }),
        description: raw.description,
        parameters: parameters.value,
        ...(raw.renderer === undefined ? {} : { renderer: raw.renderer }),
        source: parameters.path,
      },
      MANIFEST,
    );
  }
}

type RawCommand = Static<typeof RawCommandSchema>;

/** The handler and prompt body of a command, or null after reporting why it is skipped. */
async function commandBody(
  state: AtdState,
  raw: RawCommand,
  at: string,
): Promise<{ handler: CommandHandler; segments: CommandSegment[]; source: string } | null> {
  const item = { kind: 'command', name: raw.name } as const;
  const handler = raw.handler;
  switch (handler.kind) {
    case 'prompt': {
      if ((handler.template === undefined) === (handler.file === undefined)) {
        return skip(state, item, 'a prompt handler needs exactly one of "template" and "file".');
      }
      const file =
        handler.file === undefined ? null : await bundleText(state, handler.file, `${at} file`);
      if (handler.file !== undefined && file === null) return null;
      const body = file?.text ?? handler.template ?? '';
      return {
        handler: { kind: 'prompt' },
        segments: parseCommandTemplate(body, 'pi', []),
        source: file?.path ?? MANIFEST,
      };
    }
    case 'runtime':
      return requireRuntime(state, item) ? { handler, segments: [], source: MANIFEST } : null;
    case 'view':
      return isTaken(state.ctx, 'view', handler.view)
        ? { handler, segments: [], source: MANIFEST }
        : skip(state, item, `view "${handler.view}" is not a view of this plugin.`);
    case 'surface': {
      const surface = surfaceNamed(state, handler.surface);
      return surface !== undefined && OPENABLE_SURFACES.has(surface.type)
        ? { handler, segments: [], source: MANIFEST }
        : skip(
            state,
            item,
            `surface "${handler.surface}" is not a window, panel or overlay of this plugin.`,
          );
    }
  }
}

export async function loadCommands(state: AtdState, value: unknown, at: string): Promise<void> {
  for (const raw of readClosedList(state.ctx, RawCommandSchema, value, at, MANIFEST)) {
    const where = `${at} "${raw.name}"`;
    const body = await commandBody(state, raw, where);
    if (body === null) continue;
    const icon = await optionalFile(state, raw.icon, `${where} icon`);
    if (icon === null) continue;
    if (icon !== undefined && !icon.toLowerCase().endsWith('.svg')) {
      skip(state, { kind: 'command', name: raw.name }, `icon "${icon}" is not an SVG file.`);
      continue;
    }
    addComponent(
      state.ctx,
      {
        kind: 'command',
        name: raw.name,
        description: raw.description ?? '',
        ...(raw.argumentHint === undefined ? {} : { argumentHint: raw.argumentHint }),
        arguments: [],
        segments: body.segments,
        allowedTools: [],
        handler: body.handler,
        placements: [...new Set(raw.placements ?? [])],
        ...(raw.title === undefined ? {} : { title: raw.title }),
        ...(raw.suggestedShortcut === undefined
          ? {}
          : { suggestedShortcut: raw.suggestedShortcut }),
        ...(icon === undefined ? {} : { icon }),
        ...(raw.symbol === undefined ? {} : { symbol: raw.symbol }),
        source: body.source,
      },
      body.source,
    );
  }
}

export function loadStatusItems(state: AtdState, value: unknown, at: string): void {
  for (const raw of readClosedList(state.ctx, RawStatusItemSchema, value, at, MANIFEST)) {
    if (raw.command !== undefined && !isTaken(state.ctx, 'command', raw.command)) {
      skip(
        state,
        { kind: 'statusItem', name: raw.name },
        `command "${raw.command}" is not a command of this plugin.`,
      );
      continue;
    }
    addComponent(state.ctx, { kind: 'statusItem', ...raw, source: MANIFEST }, MANIFEST);
  }
}

export function loadAutomations(state: AtdState, value: unknown, at: string): void {
  for (const raw of readClosedList(state.ctx, RawAutomationSchema, value, at, MANIFEST)) {
    const { action } = raw;
    if (action.kind === 'command' && !isTaken(state.ctx, 'command', action.command)) {
      skip(
        state,
        { kind: 'automation', name: raw.name },
        `command "${action.command}" is not a command of this plugin.`,
      );
      continue;
    }
    addComponent(
      state.ctx,
      {
        kind: 'automation',
        name: raw.name,
        ...(raw.title === undefined ? {} : { title: raw.title }),
        trigger: { ...raw.trigger },
        action,
        source: MANIFEST,
      },
      MANIFEST,
    );
  }
}

export function loadTriggers(state: AtdState, value: unknown, at: string): void {
  for (const raw of readClosedList(state.ctx, RawTriggerSchema, value, at, MANIFEST)) {
    const item = { kind: 'trigger', name: raw.name } as const;
    if (!requireRuntime(state, item)) continue;
    const base = {
      ...item,
      ...(raw.title === undefined ? {} : { title: raw.title }),
      fn: raw.fn,
      source: MANIFEST,
    };
    switch (raw.kind) {
      case 'hotkey':
        addComponent(
          state.ctx,
          { ...base, on: { kind: 'hotkey', shortcut: raw.shortcut } },
          MANIFEST,
        );
        break;
      case 'schedule':
        addComponent(
          state.ctx,
          { ...base, on: { kind: 'schedule', schedule: raw.schedule } },
          MANIFEST,
        );
        break;
      case 'event':
        addComponent(state.ctx, { ...base, on: { kind: 'event', event: raw.event } }, MANIFEST);
        break;
      case 'fileOpen':
        addComponent(state.ctx, { ...base, on: { kind: 'fileOpen', types: raw.types } }, MANIFEST);
        break;
    }
  }
}
