import { useId, useMemo, useState } from 'react';
import { CircleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  settingFields,
  type PluginDetail,
  type PluginSettings,
  type PluginSettingsRequest,
} from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import { Label } from '@atd/ui/components/label';
import { Switch } from '@atd/ui/components/switch';
import { useSettingsUnsavedChanges } from '../settings/settings-unsaved-changes';
import './plugin-page-flow.css';
import {
  checkDraft,
  settingDraft,
  type SettingDraft,
  type SettingIssue,
} from './plugin-settings-draft';
import { SettingFields } from './plugin-settings-fields';
import { useSettingIssueText } from './plugin-settings-issues';
import type { PluginResult } from './use-plugin-mutations';

type Values = PluginSettingsRequest['values'];

const draftOf = (settings: PluginSettings) =>
  settingDraft(settingFields(settings.schema).fields, (key) => settings.values[key]?.value);

const schemaText = (schema: PluginSettings['schema'], key: 'description') => {
  const text = schema[key];
  return typeof text === 'string' && text.trim() ? text : undefined;
};

/**
 * A plugin's own settings (best.atd `contributes.settings`), on its page's Settings tab under
 * Scheme A's flat `.plugin-flow-group`: non-switch controls via `SettingFields`, boolean switches
 * as horizontal `.plugin-flow-row`s, and a `.plugin-flow-footer-row` with compact `sm` Save.
 */
export function PluginSettingsForm({
  settings,
  disabled,
  pending,
  onSave,
}: {
  settings: PluginSettings;
  disabled: boolean;
  pending: boolean;
  onSave: (values: Values) => Promise<PluginResult<PluginDetail>>;
}) {
  const { t, i18n } = useTranslation('plugins');
  const issueText = useSettingIssueText();
  const formId = useId();
  const { fields, unsupported } = useMemo(() => settingFields(settings.schema), [settings.schema]);
  const regularFields = useMemo(
    () => fields.filter((field) => field.control !== 'switch'),
    [fields],
  );
  const switchFields = useMemo(
    () => fields.filter((field) => field.control === 'switch'),
    [fields],
  );
  const initial = useMemo(() => draftOf(settings), [settings]);
  const [draft, setDraftState] = useState<SettingDraft>(initial);
  const [cleared, setCleared] = useState<ReadonlySet<string>>(new Set());
  const [issues, setIssues] = useState<Record<string, SettingIssue>>({});
  const [formError, setFormError] = useState('');
  const [saved, setSaved] = useState(false);
  const isSet = (key: string) => settings.values[key]?.set === true;
  // Leaving the plugin's page with edits asks first; a save stays on the page.
  useSettingsUnsavedChanges(
    cleared.size > 0 || fields.some((field) => draft[field.key] !== initial[field.key]),
  );

  function submit() {
    const checked = checkDraft(fields, draft, (key) => isSet(key) && !cleared.has(key));
    setIssues(checked.issues);
    setFormError('');
    setSaved(false);
    const first = fields.find((field) => checked.issues[field.key]);
    if (first) {
      document.getElementById(`${formId}-${first.key}`)?.focus();
      return;
    }
    const values: Values = {};
    for (const field of fields) {
      const { key } = field;
      if (!Object.hasOwn(checked.values, key)) continue;
      const value = checked.values[key] ?? null;
      const secret = field.control === 'text' && field.secret;
      // A secret is sent when it is new or cleared; any other field when it changed.
      if (secret ? value !== null || cleared.has(key) : draft[key] !== initial[key])
        values[key] = value;
    }
    void onSave(values).then((result) => {
      if (!result.ok) {
        setFormError(result.error);
        return;
      }
      if (result.value.settings) setDraftState(draftOf(result.value.settings));
      setCleared(new Set());
      setSaved(true);
    });
  }

  const description = schemaText(settings.schema, 'description');
  const fixed = new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(
    unsupported.map((setting) => setting.title),
  );
  const errorNode = formError ? (
    <p role="alert" className="settings-inline-error">
      <CircleAlert aria-hidden />
      <span>{formError}</span>
    </p>
  ) : null;

  return (
    <form
      className="plugin-flow-group"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled && !pending) submit();
      }}
    >
      {description ? (
        <div className="plugin-flow-row-stack">
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
      ) : null}
      {regularFields.length > 0 ? (
        <div className="plugin-flow-fields">
          <SettingFields
            fields={regularFields}
            draft={draft}
            issues={issues}
            idPrefix={formId}
            disabled={disabled}
            pending={pending}
            secrets={{
              isSet,
              cleared,
              toggle: (key) => {
                const next = new Set(cleared);
                if (!next.delete(key)) next.add(key);
                setCleared(next);
                setDraftState({ ...draft, [key]: '' });
                setSaved(false);
              },
            }}
            onChange={(key, value) => {
              setDraftState({ ...draft, [key]: value });
              setSaved(false);
            }}
          />
          {errorNode ? <div className="plugin-flow-fields-error">{errorNode}</div> : null}
        </div>
      ) : null}
      {switchFields.map((field) => {
        const id = `${formId}-${field.key}`;
        const issue = issues[field.key];
        return (
          <div key={field.key} className="plugin-flow-row">
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <Label htmlFor={id} className="text-sm font-medium text-foreground">
                {field.title}
              </Label>
              {field.description ? (
                <p className="text-xs wrap-anywhere text-muted-foreground">{field.description}</p>
              ) : null}
              {issue ? (
                <p id={`${id}-issue`} role="alert" className="text-xs text-destructive">
                  {issueText(issue)}
                </p>
              ) : null}
            </div>
            <Switch
              id={id}
              disabled={disabled}
              aria-disabled={pending || undefined}
              aria-busy={pending || undefined}
              className="aria-disabled:opacity-50"
              checked={draft[field.key] === true}
              aria-describedby={issue ? `${id}-issue` : undefined}
              onCheckedChange={(next) => {
                if (!pending) {
                  setDraftState({ ...draft, [field.key]: next });
                  setSaved(false);
                }
              }}
            />
          </div>
        );
      })}
      {regularFields.length === 0 && errorNode ? (
        <div className="plugin-flow-row">{errorNode}</div>
      ) : null}
      {unsupported.length ? (
        <div className="plugin-flow-row">
          <p className="text-xs text-muted-foreground">
            {t('settings.unsupported', { list: fixed })}
          </p>
        </div>
      ) : null}
      {fields.length > 0 ? (
        <div className="plugin-flow-footer-row">
          <output className="plugin-text-subtle text-xs">
            {saved ? t('settings.saved') : t('settings.note')}
          </output>
          <Button
            type="submit"
            size="sm"
            disabled={disabled}
            aria-disabled={pending || undefined}
            aria-busy={pending || undefined}
            className="aria-disabled:opacity-50"
          >
            {t('settings.save')}
          </Button>
        </div>
      ) : null}
    </form>
  );
}
