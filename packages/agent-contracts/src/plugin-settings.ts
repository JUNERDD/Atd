import { Type, type Static } from 'typebox';
import Schema from 'typebox/schema';

/**
 * Plugin settings (plugin-system plan T5.7): the JSON Schema a plugin declares as best.atd
 * `contributes.settings`, which the plugin page renders as its Settings tab (a host view's `form`
 * node reads its fields the same way), and the values the service stores for it.
 *
 * Atd edits a flat subset: the schema's top-level `properties` whose names match
 * `PLUGIN_SETTING_KEY_PATTERN` and whose schema holds one scalar, a `boolean`, a `string`, a
 * `number` or `integer`, or a choice (`enum`, or `oneOf` of `{ const, title }`). A string with
 * `writeOnly: true` is a secret: the service keeps it in the keychain and reports only whether it
 * is set, and the plugin's runtime receives its value. `writeOnly` on anything but a free string
 * is unsupported, so a value its author meant to keep secret is never stored or shown in the
 * clear. Any other property is unsupported: the page
 * names it and the runtime gets its `default`. A value is checked against its property's own
 * schema with TypeBox's JSON Schema engine (draft 2020-12), by the form before a save and by the
 * service for every write.
 *
 * Route: `PUT /v1/plugins/:id/settings` PluginSettingsRequest → PluginDetail.
 */

export const PLUGIN_SETTING_KEY_PATTERN = '^[A-Za-z_][A-Za-z0-9_]*$';
const KEY = new RegExp(PLUGIN_SETTING_KEY_PATTERN);

export const PluginSettingValueSchema = Type.Union([
  Type.String({ maxLength: 65_536 }),
  Type.Number(),
  Type.Boolean(),
]);
export type PluginSettingValue = Static<typeof PluginSettingValueSchema>;

/**
 * A field's state: `set` when the user stored a value (a secret: when the keychain holds one), and
 * `value`, the value in effect, the stored one or else the default. A secret's value is never
 * returned.
 */
export const PluginSettingStateSchema = Type.Object(
  { set: Type.Boolean(), value: Type.Optional(PluginSettingValueSchema) },
  { additionalProperties: false },
);
export type PluginSettingState = Static<typeof PluginSettingStateSchema>;

/** `PluginDetail.settings`: present when the installed plugin declares a settings schema. */
export const PluginSettingsSchema = Type.Object(
  {
    /** The declared schema, its titles and descriptions in the UI language. */
    schema: Type.Record(Type.String(), Type.Unknown()),
    /** The state of every supported field, by key. */
    values: Type.Record(Type.String({ maxLength: 128 }), PluginSettingStateSchema),
  },
  { additionalProperties: false },
);
export type PluginSettings = Static<typeof PluginSettingsSchema>;

/** Values to store by key; `null` clears one (the field then has its default again). */
export const PluginSettingsRequestSchema = Type.Object(
  {
    values: Type.Record(
      Type.String({ maxLength: 128 }),
      Type.Union([PluginSettingValueSchema, Type.Null()]),
    ),
  },
  { additionalProperties: false },
);
export type PluginSettingsRequest = Static<typeof PluginSettingsRequestSchema>;

export interface SettingChoice {
  value: PluginSettingValue;
  label: string;
}

interface SettingFieldBase {
  key: string;
  /** The property's `title`, else its key. */
  title: string;
  description?: string;
  /** Verified `https://` documentation or console link for obtaining this setting's value. */
  helpUrl?: string;
  required: boolean;
  /** The property's own schema, which `checkSettingValue` applies. */
  schema: object;
}

export type SettingField = SettingFieldBase &
  (
    | { control: 'switch'; default?: boolean }
    | { control: 'choice'; choices: SettingChoice[]; default?: PluginSettingValue }
    | { control: 'text'; secret: boolean; default?: string; placeholder?: string }
    | { control: 'number'; integer: boolean; default?: number }
  );

/** A property the form cannot edit; the plugin gets its default. */
export interface UnsupportedSetting {
  key: string;
  title: string;
}

export interface SettingFields {
  fields: SettingField[];
  unsupported: UnsupportedSetting[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isScalar(value: unknown): value is PluginSettingValue {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

/** Accepts only credential-free `https://` URLs up to 512 chars; silently drops invalid values. */
function helpUrlOf(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 512) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return undefined;
  return value;
}

/** `enum` values, or `oneOf` branches that are each `{ const, title? }`; else none. */
function choicesOf(property: Record<string, unknown>): SettingChoice[] | undefined {
  const { enum: listed, oneOf } = property;
  if (Array.isArray(listed) && listed.length > 0 && listed.every(isScalar))
    return listed.map((value) => ({ value, label: String(value) }));
  if (!Array.isArray(oneOf) || oneOf.length === 0) return undefined;
  const choices: SettingChoice[] = [];
  for (const branch of oneOf) {
    if (!isRecord(branch) || !isScalar(branch.const)) return undefined;
    choices.push({ value: branch.const, label: text(branch.title) ?? String(branch.const) });
  }
  return choices;
}

/** The field one property describes, or none when it is not a single editable scalar. */
function fieldOf(
  key: string,
  property: Record<string, unknown>,
  required: boolean,
): SettingField | undefined {
  const title = text(property.title) ?? key;
  const description = text(property.description);
  const helpUrl = helpUrlOf(property.helpUrl);
  const base = {
    key,
    title,
    required,
    schema: property,
    ...(description ? { description } : {}),
    ...(helpUrl ? { helpUrl } : {}),
  };
  // A default the field's own schema refuses is not offered as one.
  const fallback = Schema.Check(property, property.default) ? property.default : undefined;
  const choices = choicesOf(property);
  // Only a free string can be a secret (keychain); a secret choice or number is not editable.
  if (property.writeOnly === true && (choices || property.type !== 'string')) return undefined;
  if (choices)
    return {
      ...base,
      control: 'choice',
      choices,
      ...(isScalar(fallback) ? { default: fallback } : {}),
    };
  switch (property.type) {
    case 'boolean':
      return {
        ...base,
        control: 'switch',
        ...(typeof fallback === 'boolean' ? { default: fallback } : {}),
      };
    case 'string': {
      const examples = property.examples;
      const placeholder = Array.isArray(examples) ? text(examples[0]) : undefined;
      return {
        ...base,
        control: 'text',
        secret: property.writeOnly === true,
        ...(typeof fallback === 'string' ? { default: fallback } : {}),
        ...(placeholder ? { placeholder } : {}),
      };
    }
    case 'number':
    case 'integer':
      return {
        ...base,
        control: 'number',
        integer: property.type === 'integer',
        ...(typeof fallback === 'number' ? { default: fallback } : {}),
      };
    default:
      return undefined;
  }
}

/**
 * The editable fields of a settings (or host view form) schema in declaration order, and the
 * properties it cannot edit. A schema that is not an object with `properties` has no fields.
 */
export function settingFields(schema: unknown): SettingFields {
  const fields: SettingField[] = [];
  const unsupported: UnsupportedSetting[] = [];
  if (!isRecord(schema) || !isRecord(schema.properties)) return { fields, unsupported };
  const required = new Set(
    Array.isArray(schema.required)
      ? schema.required.filter((key): key is string => typeof key === 'string')
      : [],
  );
  for (const [key, property] of Object.entries(schema.properties)) {
    const field =
      isRecord(property) && KEY.test(key) && key.length <= 128
        ? fieldOf(key, property, required.has(key))
        : undefined;
    if (field) fields.push(field);
    else unsupported.push({ key, title: (isRecord(property) && text(property.title)) || key });
  }
  return { fields, unsupported };
}

/** Why a value does not fit its field: the failed keyword, its bound, TypeBox's message. */
export interface SettingProblem {
  /** `type`, `minimum`, `maxLength`, `pattern`, `format`, `enum`, `const`, … */
  keyword: string;
  /** The bound of `minimum`, `maximum`, `minLength`, `maxLength` and the exclusive bounds. */
  limit?: number;
  /** English, for the service's error and logs; forms word the keyword themselves. */
  message: string;
}

/** The first problem of `value` against its field's schema; none when it fits. */
export function checkSettingValue(field: SettingField, value: unknown): SettingProblem | undefined {
  const [valid, errors] = Schema.Errors(field.schema, value);
  const first = errors[0];
  if (valid || !first) return undefined;
  const limit: unknown = Reflect.get(first.params, 'limit');
  return {
    keyword: first.keyword,
    ...(typeof limit === 'number' ? { limit } : {}),
    message: first.message,
  };
}
