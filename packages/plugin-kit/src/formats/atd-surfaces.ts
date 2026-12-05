import type { Static } from 'typebox';
import { SURFACE_TOOL_REF_PATTERN, type SurfaceComponent } from '../model/atd-components.js';
import { report, type AdapterContext } from './context.js';
import type { RawSurfaceSchema } from './atd-raw.js';
import { MANIFEST, skip, type AtdState } from './atd-state.js';

/**
 * The type-specific rules of `contributes.surfaces`: which optional fields apply to which surface
 * type, the single settings surface, and the `<mcp server>/<tool>` references a `toolRenderer`
 * draws. A field on the wrong type is reported and dropped; the surface itself still loads.
 */

type RawSurface = Static<typeof RawSurfaceSchema>;
type SurfaceOptions = Pick<SurfaceComponent, 'window' | 'material' | 'tools'>;

const TOOL_REF = new RegExp(SURFACE_TOOL_REF_PATTERN);
/**
 * A window or panel page loads as `ai-userapp://<runtime>/<entry>` beside its own files, so the
 * document's file name is a single URL-safe segment that cannot shadow the reserved `/api` path
 * (the shell refuses any other entry).
 */
const STANDALONE_ENTRY = /^(?!\.)(?!api$)[A-Za-z0-9._-]{1,255}$/;

export function surfaceNamed(state: AtdState, name: string): SurfaceComponent | undefined {
  return state.ctx.components.find(
    (component): component is SurfaceComponent =>
      component.kind === 'surface' && component.name === name,
  );
}

function warnSurface(ctx: AdapterContext, name: string, message: string): void {
  report(ctx, 'warning', 'invalid-component', `surface "${name}": ${message}`, {
    path: MANIFEST,
    component: { kind: 'surface', name },
  });
}

/** Distinct well-formed tool references, or undefined when none remain. */
function toolRefs(state: AtdState, raw: RawSurface): string[] | undefined {
  if (raw.tools === undefined) return undefined;
  if (raw.kind !== 'toolRenderer') {
    warnSurface(state.ctx, raw.name, '"tools" applies only to toolRenderer surfaces; ignored.');
    return undefined;
  }
  const refs: string[] = [];
  for (const ref of raw.tools) {
    if (!TOOL_REF.test(ref)) {
      warnSurface(state.ctx, raw.name, `tool "${ref}" is not "<mcp server>/<tool>"; ignored.`);
    } else if (!refs.includes(ref)) {
      refs.push(ref);
    }
  }
  return refs.length === 0 ? undefined : refs;
}

/**
 * The optional fields `raw` keeps for its type, or null after reporting why the surface is
 * skipped (a plugin has at most one settings surface).
 */
export function surfaceOptions(state: AtdState, raw: RawSurface): SurfaceOptions | null {
  if (
    raw.kind === 'settings' &&
    state.ctx.components.some(
      (component) => component.kind === 'surface' && component.type === 'settings',
    )
  ) {
    return skip(state, { kind: 'surface', name: raw.name }, 'a plugin has one settings surface.');
  }
  const standalone = raw.kind === 'window' || raw.kind === 'panel';
  if (standalone && !STANDALONE_ENTRY.test(raw.document.split('/').at(-1) ?? '')) {
    return skip(
      state,
      { kind: 'surface', name: raw.name },
      'a window or panel document needs a file name of letters, digits, ".", "_" or "-".',
    );
  }
  for (const field of ['window', 'material'] as const) {
    if (raw[field] !== undefined && !standalone) {
      warnSurface(
        state.ctx,
        raw.name,
        `"${field}" applies only to window and panel surfaces; ignored.`,
      );
    }
  }
  const tools = toolRefs(state, raw);
  return {
    ...(standalone && raw.window !== undefined ? { window: raw.window } : {}),
    ...(standalone && raw.material !== undefined ? { material: raw.material } : {}),
    ...(tools === undefined ? {} : { tools }),
  };
}

/**
 * Drops `toolRenderer` tool references whose server is not an MCP component of the plugin. The
 * plugin's `mcp.json` loads after the Atd extension, so this runs once the whole bundle is read;
 * it edits the surfaces in `ctx` before the result is assembled.
 */
export function checkToolRendererServers(ctx: AdapterContext): void {
  const servers = new Set(
    ctx.components.filter((component) => component.kind === 'mcp').map(({ name }) => name),
  );
  for (const component of ctx.components) {
    if (component.kind !== 'surface' || component.tools === undefined) continue;
    const tools = component.tools.filter((ref) => {
      const server = ref.slice(0, ref.indexOf('/'));
      if (servers.has(server)) return true;
      warnSurface(ctx, component.name, `"${server}" is not an MCP server of this plugin; ignored.`);
      return false;
    });
    if (tools.length === 0) delete component.tools;
    else component.tools = tools;
  }
}
