import { localize, type AtdLocales } from '@atd/plugin-kit';

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A schema node with its own `title` and `description` resolved; other keys untouched. */
function withText(node: Json, resolve: (text: string) => string): Json {
  const next: Json = { ...node };
  for (const key of ['title', 'description'] as const) {
    const value = node[key];
    if (typeof value === 'string') next[key] = resolve(value);
  }
  return next;
}

/**
 * A settings schema as the plugin page shows it: `%key%` texts of the schema, of each top-level
 * property and of each `oneOf` choice resolved from the plugin's locale tables for `language`
 * (falling back to English, then the text as written). Validation never reads these texts.
 */
export function localizedSettingsSchema(
  schema: Json,
  locales: AtdLocales | undefined,
  language: string,
): Json {
  const resolve = (text: string) => localize(locales, text, language);
  const root = withText(schema, resolve);
  if (!isRecord(schema.properties)) return root;
  const properties: Json = {};
  for (const [key, property] of Object.entries(schema.properties)) {
    if (!isRecord(property)) {
      properties[key] = property;
      continue;
    }
    const next = withText(property, resolve);
    if (Array.isArray(property.oneOf))
      next.oneOf = property.oneOf.map((branch) =>
        isRecord(branch) ? withText(branch, resolve) : branch,
      );
    properties[key] = next;
  }
  return { ...root, properties };
}
