import type { KeyboardEvent, PointerEvent } from 'react';
import { ExternalLink } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { SettingField } from '@atd/agent-contracts';
import { Badge } from '@atd/ui/components/badge';
import { Button } from '@atd/ui/components/button';
import { Input } from '@atd/ui/components/input';
import { Label } from '@atd/ui/components/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@atd/ui/components/select';
import { Switch } from '@atd/ui/components/switch';
import { showErrorToast } from '../../components/toast-store';
import type { SettingDraft, SettingIssue } from './plugin-settings-draft';
import { useSettingIssueText } from './plugin-settings-issues';

/** Stored secrets on the plugin page: whether one is set, and the Clear / Keep choice. */
export interface SecretControls {
  isSet: (key: string) => boolean;
  cleared: ReadonlySet<string>;
  toggle: (key: string) => void;
}

/**
 * The controls of a flat JSON Schema form (agent-contracts `settingFields`): a switch, a list of
 * choices, a text or secret field, or a number. Each field shows its title, `Required` when it
 * must hold a value, its description and its issue. The caller lays the fields out and owns the
 * draft. While `pending`, the controls keep their focus but take no input.
 */
export function SettingFields({
  fields,
  draft,
  issues,
  idPrefix,
  disabled,
  pending,
  secrets,
  onChange,
}: {
  fields: readonly SettingField[];
  draft: SettingDraft;
  issues: Readonly<Record<string, SettingIssue>>;
  idPrefix: string;
  disabled: boolean;
  pending: boolean;
  /** The plugin page's stored secrets; a host view form has none. */
  secrets?: SecretControls;
  onChange: (key: string, value: string | boolean) => void;
}) {
  const { t } = useTranslation('plugins');
  const issueText = useSettingIssueText();
  const busy = { 'aria-disabled': pending || undefined, 'aria-busy': pending || undefined };
  // Keeps a Select closed while pending; Tab still moves focus on.
  const block = (event: KeyboardEvent | PointerEvent) => {
    if (pending && (!('key' in event) || event.key !== 'Tab')) event.preventDefault();
  };
  const change = (key: string, value: string | boolean) => {
    if (!pending) onChange(key, value);
  };

  const control = (field: SettingField, id: string, invalid: boolean) => {
    const value = draft[field.key];
    const described = invalid ? `${id}-issue` : undefined;
    if (field.control === 'switch')
      return (
        <Switch
          id={id}
          {...busy}
          className="aria-disabled:opacity-50"
          checked={value === true}
          disabled={disabled}
          aria-describedby={described}
          onCheckedChange={(next) => change(field.key, next)}
        />
      );
    const text = typeof value === 'string' ? value : '';
    if (field.control === 'choice')
      return (
        <Select
          {...(text ? { value: text } : {})}
          disabled={disabled}
          onValueChange={(next) => change(field.key, next)}
        >
          <SelectTrigger
            id={id}
            {...busy}
            className="w-full aria-disabled:opacity-50"
            aria-invalid={invalid}
            aria-describedby={described}
            onPointerDown={block}
            onKeyDown={block}
          >
            <SelectValue placeholder={t('settings.choose')} />
          </SelectTrigger>
          <SelectContent>
            {field.choices.map((choice, index) => (
              <SelectItem key={JSON.stringify(choice.value)} value={String(index)}>
                {choice.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
    const secret = field.control === 'text' && field.secret;
    const stored = secret && secrets?.isSet(field.key) === true;
    const placeholder = stored
      ? t('settings.secretStored')
      : field.control === 'text'
        ? field.placeholder
        : undefined;
    return (
      <Input
        id={id}
        type={secret ? 'password' : field.control === 'number' ? 'number' : 'text'}
        inputMode={field.control === 'number' ? (field.integer ? 'numeric' : 'decimal') : undefined}
        value={text}
        disabled={disabled || secrets?.cleared.has(field.key) === true}
        readOnly={pending}
        aria-busy={pending || undefined}
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        aria-invalid={invalid}
        aria-describedby={described}
        onChange={(event) => onChange(field.key, event.target.value)}
      />
    );
  };

  return fields.map((field) => {
    const id = `${idPrefix}-${field.key}`;
    const issue = issues[field.key];
    const secret = field.control === 'text' && field.secret && secrets !== undefined;
    const isSet = secret && secrets.isSet(field.key);
    const isCleared = secret && secrets.cleared.has(field.key);
    const { helpUrl } = field;
    return (
      // `settings-field`: in an `aligned-fields` grid the header and everything under it take one
      // row each, so parallel fields keep their controls level whatever their headers hold.
      <div key={field.key} className="settings-field">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Label htmlFor={id}>{field.title}</Label>
          {field.required ? (
            <span className="text-xs text-muted-foreground">{t('settings.requiredLabel')}</span>
          ) : null}
          {secret ? (
            <Badge variant="outline">
              {isSet && !isCleared ? t('settings.set') : t('settings.unset')}
            </Badge>
          ) : null}
          {helpUrl ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="ml-auto text-muted-foreground hover:text-foreground"
              aria-label={t('settings.getKeyFor', { field: field.title })}
              title={helpUrl}
              onClick={() => {
                const open = window.desktop?.agent?.openLink(helpUrl);
                if (open) void open.catch((error: unknown) => showErrorToast(error));
              }}
            >
              {t('settings.getKey')}
              <ExternalLink data-icon="inline-end" aria-hidden="true" />
            </Button>
          ) : null}
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <div className="min-w-0 flex-1">{control(field, id, issue !== undefined)}</div>
            {secret && isSet ? (
              <Button
                type="button"
                variant="outline"
                disabled={disabled}
                {...busy}
                className="aria-disabled:opacity-50"
                onClick={() => {
                  if (!pending) secrets.toggle(field.key);
                }}
              >
                {isCleared ? t('settings.keep') : t('settings.clear')}
              </Button>
            ) : null}
          </div>
          {field.description ? (
            <p className="text-sm wrap-anywhere text-muted-foreground">{field.description}</p>
          ) : null}
          {issue ? (
            <p id={`${id}-issue`} role="alert" className="text-xs text-destructive">
              {issueText(issue)}
            </p>
          ) : null}
        </div>
      </div>
    );
  });
}
