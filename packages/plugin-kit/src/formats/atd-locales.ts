import type { AtdLocales, AtdPermissions, AtdPrerequisite } from '../model/atd.js';
import { LANGUAGE_TAG_PATTERN } from '../model/atd.js';
import type { PluginComponent } from '../model/kinds.js';
import { LOCALE_REFERENCE_PATTERN } from '../model/primitives.js';
import { isRecord, listDir, readJson, report, reportEscape, statPath } from './context.js';
import { joinPath, normalizeRelative } from './paths.js';
import { MANIFEST, type AtdState } from './atd-state.js';

/** The fallback language every plugin with locale references must provide. */
export const FALLBACK_LANGUAGE = 'en';

const LANGUAGE_TAG = new RegExp(LANGUAGE_TAG_PATTERN);
const LOCALE_REFERENCE = new RegExp(LOCALE_REFERENCE_PATTERN);
const MAX_LANGUAGES = 64;
const MAX_KEYS = 2000;

/** One `<lng>.json`: a flat object of string values; other entries are reported and dropped. */
async function readTable(state: AtdState, path: string): Promise<Record<string, string> | null> {
  const value = await readJson(state.ctx, path);
  if (value === undefined) return null;
  if (!isRecord(value)) {
    report(state.ctx, 'warning', 'invalid-component', `"${path}" must hold a JSON object.`, {
      path,
    });
    return null;
  }
  const table: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value).slice(0, MAX_KEYS)) {
    if (typeof entry === 'string' && key.length <= 128 && entry.length <= 4000) {
      table[key] = entry;
    } else {
      report(
        state.ctx,
        'warning',
        'invalid-component',
        `Locale key "${key}" must be a string of at most 4000 characters; ignored.`,
        { path },
      );
    }
  }
  return table;
}

/**
 * Reads `best.atd.locales`, a directory of `<language>.json` tables. Missing or unreadable files
 * are reported; the tables that load are kept.
 */
export async function loadLocales(state: AtdState, raw: unknown): Promise<AtdLocales> {
  if (raw === undefined) return {};
  if (typeof raw !== 'string' || raw.length > 1024) {
    report(
      state.ctx,
      'warning',
      'invalid-component',
      'best.atd.locales must be a directory path; ignored.',
      { path: MANIFEST },
    );
    return {};
  }
  const dir = normalizeRelative(raw);
  if (dir === null || dir === '') {
    reportEscape(state.ctx, raw);
    return {};
  }
  if ((await statPath(state.ctx, dir)) !== 'dir') {
    report(
      state.ctx,
      'warning',
      'invalid-component',
      `best.atd.locales: "${dir}" is not a directory; ignored.`,
      { path: MANIFEST },
    );
    return {};
  }
  const locales: AtdLocales = {};
  for (const entry of await listDir(state.ctx, dir)) {
    const language = entry.name.replace(/\.json$/, '');
    if (entry.kind !== 'file' || language === entry.name) continue;
    const path = joinPath(dir, entry.name);
    if (!LANGUAGE_TAG.test(language) || Object.keys(locales).length >= MAX_LANGUAGES) {
      report(
        state.ctx,
        'warning',
        'invalid-component',
        `"${path}" is not named by a language tag (en, zh-CN); ignored.`,
        { path },
      );
      continue;
    }
    const table = await readTable(state, path);
    if (table !== null) locales[language] = table;
  }
  return locales;
}

/** The fields of a component the host shows to people, which may be `%key%` references. */
export function localizableTexts(component: PluginComponent): (string | undefined)[] {
  switch (component.kind) {
    case 'skill':
    case 'agent':
    case 'mcp':
    case 'hook':
      return [];
    case 'command':
      return [component.title, component.description];
    case 'instruction':
      return [component.description];
    case 'rule':
      return [component.reason];
    case 'theme':
    case 'surface':
    case 'automation':
    case 'trigger':
    case 'statusItem':
      return [component.title];
    case 'tool':
      return [component.title];
    case 'view':
    case 'preset':
      return [component.title, component.description];
  }
}

/** The locale key `text` refers to, or null for literal text. */
export function localeKey(text: string): string | null {
  return LOCALE_REFERENCE.exec(text)?.[1] ?? null;
}

/**
 * Reports `%key%` references the `en` table cannot resolve; they are shown as written. Covers the
 * components the Atd extension added (`components`) and every capability purpose.
 */
export function checkLocaleReferences(
  state: AtdState,
  locales: AtdLocales,
  components: readonly PluginComponent[],
  permissions: AtdPermissions,
  prerequisites: readonly AtdPrerequisite[] = [],
  detailTexts: readonly (string | undefined)[] = [],
): void {
  const fallback = Object.hasOwn(locales, FALLBACK_LANGUAGE)
    ? locales[FALLBACK_LANGUAGE]
    : undefined;
  const references = [
    ...components.flatMap((component) => localizableTexts(component)),
    ...permissions.capabilities.map((capability) => capability.purpose),
    ...prerequisites.flatMap((entry) => [entry.label, entry.authHint]),
    ...detailTexts,
  ].flatMap((text) => {
    const key = text === undefined ? null : localeKey(text);
    return key === null ? [] : [key];
  });
  if (references.length === 0) return;
  if (fallback === undefined) {
    report(
      state.ctx,
      'warning',
      'invalid-component',
      `best.atd uses %key% texts but has no "${FALLBACK_LANGUAGE}" locale; they are shown as written.`,
      { path: MANIFEST },
    );
    return;
  }
  for (const key of new Set(references)) {
    if (Object.hasOwn(fallback, key)) continue;
    report(
      state.ctx,
      'warning',
      'invalid-component',
      `Locale key "${key}" is missing from "${FALLBACK_LANGUAGE}"; it is shown as written.`,
      { path: MANIFEST },
    );
  }
}
