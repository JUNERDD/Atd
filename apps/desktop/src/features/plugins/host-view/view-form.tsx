import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { settingFields, type HostViewNode, type PluginSettingValue } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import {
  checkDraft,
  settingDraft,
  type SettingDraft,
  type SettingIssue,
} from '../../service/plugin-settings-draft';
import { SettingFields } from '../../service/plugin-settings-fields';

type FormNode = Extract<HostViewNode, { type: 'form' }>;

/**
 * A host view's `form`: the fields of its JSON Schema as the plugin's Settings tab draws them
 * (`settingFields`), starting from its `values`, checked the same way before `submit` sends the
 * filled ones. A secret field is a password field here; nothing of it is stored. Properties Atd
 * cannot edit are left out, and the plugin's handler checks what arrives in any case.
 */
export function ViewForm({
  node,
  busy,
  onSubmit,
}: {
  node: FormNode;
  busy: boolean;
  onSubmit: (values: Record<string, PluginSettingValue>) => void;
}) {
  const { t } = useTranslation('plugins');
  const formId = useId();
  const { fields } = useMemo(() => settingFields(node.schema), [node.schema]);
  const [draft, setDraft] = useState<SettingDraft>(() =>
    settingDraft(fields, (key) => node.values?.[key]),
  );
  const [issues, setIssues] = useState<Record<string, SettingIssue>>({});
  return (
    <form
      className="flex flex-col gap-4 p-4"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        const checked = checkDraft(fields, draft);
        setIssues(checked.issues);
        const first = fields.find((field) => checked.issues[field.key]);
        if (first) {
          document.getElementById(`${formId}-${first.key}`)?.focus();
          return;
        }
        const values: Record<string, PluginSettingValue> = {};
        for (const [key, value] of Object.entries(checked.values))
          if (value !== null) values[key] = value;
        onSubmit(values);
      }}
    >
      <SettingFields
        fields={fields}
        draft={draft}
        issues={issues}
        idPrefix={formId}
        disabled={false}
        pending={busy}
        onChange={(key, value) => setDraft({ ...draft, [key]: value })}
      />
      <div className="flex justify-end">
        <Button
          type="submit"
          aria-disabled={busy || undefined}
          aria-busy={busy || undefined}
          className="aria-disabled:opacity-50"
        >
          {node.submitLabel ?? t('hostView.submit')}
        </Button>
      </div>
    </form>
  );
}
