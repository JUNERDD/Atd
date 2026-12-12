import type { TFunction } from 'i18next';
import {
  checkSettingValue,
  type PluginSettings,
  type PluginSettingsRequest,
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

/** Validates a connect form draft against stored secret markers and finds the first invalid field. */
export function validateConnectForm(
  fields: readonly SettingField[],
  draft: SettingDraft,
  cleared: ReadonlySet<string>,
  storedSettings: PluginSettings | null,
): {
  values: PluginSettingsRequest['values'];
  issues: Record<string, SettingIssue>;
  firstIssueKey: string | null;
} {
  const isSet = (key: string) => storedSettings?.values[key]?.set === true;
  const checked = checkDraft(fields, draft, (key) => isSet(key) && !cleared.has(key));
  const firstIssueKey = fields.find((field) => checked.issues[field.key])?.key ?? null;
  const values: PluginSettingsRequest['values'] = {};
  for (const field of fields) {
    if (Object.hasOwn(checked.values, field.key)) {
      values[field.key] = checked.values[field.key] ?? null;
    }
  }
  return { values, issues: checked.issues, firstIssueKey };
}

/** Translates technical connect failures into plain, jargon-free guidance for the form step. */
export function humanizeFormError(
  error: unknown,
  fields: readonly SettingField[],
  t: TFunction<'plugins'>,
): string {
  const raw = error instanceof Error ? error.message : '';
  const hasSecret = fields.some((field) => field.control === 'text' && field.secret);
  if (/401|unauthorized|invalid.?token|invalid.?key|bad credentials|authentication/i.test(raw)) {
    return hasSecret ? t('connect.form.errors.rejected') : t('connect.form.errors.denied');
  }
  if (/403|forbidden|access denied/i.test(raw)) return t('connect.form.errors.denied');
  if (/timeout|timed out|etimedout/i.test(raw)) return t('connect.form.errors.timeout');
  if (/enotfound|econnrefused|ehostunreach|unreachable|fetch failed|invalid url|host/i.test(raw)) {
    return t('connect.form.errors.unreachable');
  }
  return t('connect.form.errors.generic');
}
