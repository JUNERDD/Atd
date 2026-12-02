import { Type } from 'typebox';

/** Plugin-root-relative POSIX path (no leading `/`, no `..` segments). */
export const RelPathSchema = Type.String({ minLength: 1, maxLength: 1024 });

/** A reference into the plugin's locale tables, `%key%`; see `localize`. */
export const LOCALE_REFERENCE_PATTERN = '^%([A-Za-z0-9][A-Za-z0-9._-]{0,127})%$';

/**
 * User-facing text: written as is, or a `%key%` reference the host resolves per language from
 * the plugin's locale tables (`AtdPlugin.locales`, `localize`). Never model-visible.
 */
export const LocalizedTextSchema = Type.String({ minLength: 1, maxLength: 4000 });

/** A JSON object the kit carries verbatim for the host to interpret (a JSON Schema, a theme). */
export const JsonObjectSchema = Type.Record(Type.String(), Type.Unknown());

/**
 * An SF Symbol name for native placements (menu bar, toolbar). The host drops one the system
 * does not have, so the kit checks only its form.
 */
export const SfSymbolSchema = Type.String({
  minLength: 1,
  maxLength: 128,
  pattern: '^[a-z0-9.]+$',
});

/** Lowercase hex SHA-256. */
export const Sha256Schema = Type.String({ pattern: '^[0-9a-f]{64}$' });
