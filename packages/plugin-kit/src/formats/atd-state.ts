import type { PluginComponent } from '../model/kinds.js';
import { PathEscapeError, type FsEntry } from '../ports.js';
import {
  isRecord,
  parseJson,
  readText,
  report,
  reportEscape,
  type AdapterContext,
} from './context.js';
import { normalizeRelative } from './paths.js';

/** The manifest every inline Atd contribution is read from. */
export const MANIFEST = 'plugin.json';

/** Adapter state shared by the Atd section loaders. */
export interface AtdState {
  ctx: AdapterContext;
  /** Whether a runtime was declared and found; runtime-backed items need one. */
  hasRuntime: boolean;
}

function component(item: Pick<PluginComponent, 'kind' | 'name'>) {
  return { kind: item.kind, name: item.name };
}

/** Skips a component with an `invalid-component` warning. */
export function skip(
  state: AtdState,
  item: Pick<PluginComponent, 'kind' | 'name'>,
  reason: string,
  path: string = MANIFEST,
): null {
  report(
    state.ctx,
    'warning',
    'invalid-component',
    `${item.kind} "${item.name}" is skipped: ${reason}`,
    {
      path,
      component: component(item),
    },
  );
  return null;
}

/** Runtime-backed items (hooks, tools, triggers, runtime commands) need a runtime. */
export function requireRuntime(
  state: AtdState,
  item: Pick<PluginComponent, 'kind' | 'name'>,
): boolean {
  if (state.hasRuntime) return true;
  skip(state, item, 'it needs a runtime, and the plugin has no usable one.');
  return false;
}

/**
 * A plugin file named in the manifest: normalized and checked to be a regular file inside the
 * plugin root (the `ReadonlyFs` resolves symlinks and rejects escapes). Returns the root-relative
 * path, or null after reporting why it cannot be used.
 */
export async function bundleFile(state: AtdState, raw: string, at: string): Promise<string | null> {
  const path = normalizeRelative(raw);
  if (path === null || path === '') {
    reportEscape(state.ctx, raw);
    return null;
  }
  let kind: FsEntry['kind'] | null;
  try {
    kind = await state.ctx.fs.stat(path);
  } catch (error) {
    if (error instanceof PathEscapeError) {
      reportEscape(state.ctx, path);
      return null;
    }
    kind = null;
  }
  if (kind === 'file') return path;
  report(state.ctx, 'warning', 'invalid-component', `${at}: "${path}" is not a readable file.`, {
    path: MANIFEST,
  });
  return null;
}

/** A plugin file's text, or null after reporting. */
export async function bundleText(
  state: AtdState,
  raw: string,
  at: string,
): Promise<{ path: string; text: string } | null> {
  const path = await bundleFile(state, raw, at);
  if (path === null) return null;
  const content = await readText(state.ctx, path);
  return content === null ? null : { path, text: content };
}

/** A plugin JSON file holding an object, or null after reporting. */
export async function bundleObject(
  state: AtdState,
  raw: string,
  at: string,
): Promise<{ path: string; value: Record<string, unknown> } | null> {
  const file = await bundleText(state, raw, at);
  if (file === null) return null;
  const value = parseJson(state.ctx, file.path, file.text);
  if (value === undefined) return null;
  if (!isRecord(value)) {
    report(
      state.ctx,
      'warning',
      'invalid-component',
      `${at}: "${file.path}" must hold a JSON object.`,
      {
        path: file.path,
      },
    );
    return null;
  }
  return { path: file.path, value };
}
