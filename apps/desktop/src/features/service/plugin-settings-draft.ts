import {
  checkSettingValue,
  type PluginSettingValue,
  type SettingField,
  type SettingProblem,
} from '@atd/agent-contracts';

/**
 * What a settings form holds while it is edited: a switch's state, else the text of the field. A
 * choice holds its index among the field's choices (`''` for none), since a choice's value may be
 * a number or a boolean and a Select takes strings.
 */
export type SettingDraft = Record<string, string | boolean>;

/** Why a field's draft cannot be saved; the form words it (`SettingIssueText`). */
export type SettingIssue =
  | { kind: 'required' }
  | { kind: 'number'; integer: boolean }
  | { kind: 'schema'; problem: SettingProblem };

/** The draft of fields with these values; a secret's field starts empty. */
export function settingDraft(
  fields: readonly SettingField[],
  valueOf: (key: string) => unknown,
): SettingDraft {
  const draft: SettingDraft = {};
  for (const field of fields) {
    const value = valueOf(field.key) ?? field.default;
    if (field.control === 'switch') draft[field.key] = value === true;
    else if (field.control === 'choice') {
      const index = field.choices.findIndex((choice) => choice.value === value);
      draft[field.key] = index < 0 ? '' : String(index);
    } else if (field.control === 'text' && field.secret) draft[field.key] = '';
    else
      draft[field.key] =
        typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  }
  return draft;
}

/** One field's draft as a value: `null` when it is empty, an issue when it is no number. */
function parsed(
  field: SettingField,
  raw: string | boolean,
): PluginSettingValue | null | SettingIssue {
  if (typeof raw === 'boolean') return raw;
  if (field.control === 'choice')
    return raw === '' ? null : (field.choices[Number(raw)]?.value ?? null);
  // A secret is taken as typed; other text without the spaces around it.
  const text = field.control === 'text' && field.secret ? raw : raw.trim();
  if (text.trim() === '') return null;
  if (field.control !== 'number') return text;
  const number = Number(text);
  return Number.isFinite(number) ? number : { kind: 'number', integer: field.integer };
}

export interface CheckedDraft {
  /** Each field's value, `null` for an empty one; a kept secret is absent. */
  values: Record<string, PluginSettingValue | null>;
  issues: Record<string, SettingIssue>;
}

/**
 * Reads a draft against its fields: every value must fit its property's schema (the check the
 * service repeats), and a required field without a default must hold one. An empty secret that
 * `keeps` is kept as it is stored.
 */
export function checkDraft(
  fields: readonly SettingField[],
  draft: SettingDraft,
  keeps: (key: string) => boolean = () => false,
): CheckedDraft {
  const values: CheckedDraft['values'] = {};
  const issues: CheckedDraft['issues'] = {};
  for (const field of fields) {
    const value = parsed(field, draft[field.key] ?? '');
    if (value !== null && typeof value === 'object') {
      issues[field.key] = value;
      continue;
    }
    if (value === null) {
      if (keeps(field.key)) continue;
      if (field.required && field.default === undefined) issues[field.key] = { kind: 'required' };
      else values[field.key] = null;
      continue;
    }
    const problem = checkSettingValue(field, value);
    if (problem) issues[field.key] = { kind: 'schema', problem };
    else values[field.key] = value;
  }
  return { values, issues };
}
