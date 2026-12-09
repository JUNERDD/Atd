import type { RefObject } from 'react';
import { Lock } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import { Label } from '@atd/ui/components/label';
import { Switch } from '@atd/ui/components/switch';
import { PrimaryStepButton, StepInlineError, type ConnectController } from './plugin-connect-steps';
import { SettingFields } from './plugin-settings-fields';
import { useSettingIssueText } from './plugin-settings-issues';

/**
 * Credential and connection settings form rendered directly as a flat `.plugin-flow-group`:
 * non-switch fields in an aligned column grid (when >= 2 fields), boolean switches as hairline
 * `.plugin-flow-row` items, and a `.plugin-flow-footer-row` with keychain note and submit actions.
 */
export function FormConfigStep({
  formRef,
  formId,
  c,
  disabled = false,
  onCancel,
}: {
  formRef?: RefObject<HTMLFormElement | null>;
  formId: string;
  c: ConnectController;
  disabled?: boolean;
  onCancel?: () => void;
}) {
  const { t } = useTranslation('plugins');
  const issueText = useSettingIssueText();
  const regularFields = c.fields.filter((field) => field.control !== 'switch');
  const switchFields = c.fields.filter((field) => field.control === 'switch');
  const secrets = c.storedSettings
    ? {
        isSet: (key: string) => c.storedSettings?.values[key]?.set === true,
        cleared: c.cleared,
        toggle: c.toggleSecretClear,
      }
    : undefined;
  const hasMcpServer =
    Boolean(c.serverId) ||
    (c.preview?.plugin.components.some((item) => item.kind === 'mcp') ?? false) ||
    (c.detail?.items.some((item) => item.kind === 'mcp') ?? false);
  const submitLabel = !hasMcpServer
    ? c.busy
      ? t('connect.form.savingOnly')
      : onCancel || c.installed
        ? t('connect.form.saveSettings')
        : t('connect.form.saveAndAdd')
    : c.busy
      ? t('connect.form.saving')
      : onCancel
        ? t('connect.form.saveChanges')
        : t('connect.form.saveAndConnect');

  return (
    <form
      ref={formRef}
      id={formId}
      noValidate
      className="plugin-flow-group"
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled && !c.busy) c.handleFormSubmit(formId);
      }}
    >
      {regularFields.length > 0 || switchFields.length === 0 ? (
        <div className="plugin-flow-row-stack">
          {regularFields.length > 0 ? (
            <div
              className={
                regularFields.length >= 2
                  ? 'field-columns aligned-fields'
                  : 'flex min-w-0 flex-col gap-3'
              }
            >
              <SettingFields
                fields={regularFields}
                draft={c.draft}
                issues={c.issues}
                idPrefix={formId}
                disabled={disabled}
                pending={c.busy}
                {...(secrets ? { secrets } : {})}
                onChange={c.setField}
              />
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{t('connect.form.noFields')}</p>
          )}
          <StepInlineError message={c.inlineError} />
        </div>
      ) : null}
      {switchFields.map((field) => {
        const id = `${formId}-${field.key}`;
        const issue = c.issues[field.key];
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
              aria-disabled={c.busy || undefined}
              aria-busy={c.busy || undefined}
              className="aria-disabled:opacity-50"
              checked={c.draft[field.key] === true}
              aria-describedby={issue ? `${id}-issue` : undefined}
              onCheckedChange={(next) => {
                if (!disabled && !c.busy) c.setField(field.key, next);
              }}
            />
          </div>
        );
      })}
      {regularFields.length === 0 && switchFields.length > 0 && c.inlineError ? (
        <div className="plugin-flow-row">
          <StepInlineError message={c.inlineError} />
        </div>
      ) : null}
      <div className="plugin-flow-footer-row">
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <Lock className="size-3.5 shrink-0" aria-hidden="true" />
          {t('connect.form.keychainNote')}
        </span>
        <div className="flex shrink-0 items-center gap-2">
          {onCancel ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled || c.busy}
              onClick={onCancel}
            >
              {t('connect.cancel')}
            </Button>
          ) : null}
          <PrimaryStepButton type="submit" label={submitLabel} busy={c.busy} disabled={disabled} />
        </div>
      </div>
    </form>
  );
}
