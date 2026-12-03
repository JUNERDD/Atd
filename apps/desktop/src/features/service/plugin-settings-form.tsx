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
import { useSettingsUnsavedChanges } from '../settings/settings-unsaved-changes';
import { ExtensionDetailSection } from './extension-detail-fields';
import {
  checkDraft,
  settingDraft,
  type SettingDraft,
  type SettingIssue,
} from './plugin-settings-draft';
import { SettingFields } from './plugin-settings-fields';
import type { PluginResult } from './use-plugin-mutations';

type Values = PluginSettingsRequest['values'];

const draftOf = (settings: PluginSettings) =>
  settingDraft(settingFields(settings.schema).fields, (key) => settings.values[key]?.value);

const schemaText = (schema: PluginSettings['schema'], key: 'title' | 'description') => {
  const text = schema[key];
  return typeof text === 'string' && text.trim() ? text : undefined;
};

/**
 * A plugin's own settings (best.atd `contributes.settings`), on its page's Settings tab: one
 * control per property Atd can edit, a note naming the ones it cannot, and Save. A secret is never
 * shown: its field says whether the keychain holds one, takes a new value, or clears it on save.
 * Values are checked against their schema here and again by the service; a save sends only what
 * changed, and an emptied field returns to its default. The service's answer replaces the page's
 * detail, and the plugin's runtime gets the new values right away.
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
  const formId = useId();
  const { fields, unsupported } = useMemo(() => settingFields(settings.schema), [settings.schema]);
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

  const title = schemaText(settings.schema, 'title') ?? t('settings.title');
  const description = schemaText(settings.schema, 'description');
  const fixed = new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(
    unsupported.map((setting) => setting.title),
  );
  return (
    <ExtensionDetailSection label={title}>
      {description ? <p className="settings-field-note">{description}</p> : null}
      <form
        className="editor-fields"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!disabled && !pending) submit();
        }}
      >
        {fields.length ? (
          <div className="field-columns aligned-fields">
            <SettingFields
              fields={fields}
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
          </div>
        ) : null}
        {unsupported.length ? (
          <p className="settings-field-note">{t('settings.unsupported', { list: fixed })}</p>
        ) : null}
        {formError ? (
          <p role="alert" className="settings-inline-error">
            <CircleAlert aria-hidden />
            <span>{formError}</span>
          </p>
        ) : null}
        {fields.length ? (
          <div className="flex flex-wrap items-center justify-end gap-3">
            <output className="settings-field-note mr-auto">
              {saved ? t('settings.saved') : t('settings.note')}
            </output>
            <Button
              type="submit"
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
    </ExtensionDetailSection>
  );
}
