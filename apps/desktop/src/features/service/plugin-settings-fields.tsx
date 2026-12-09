import { useState, type KeyboardEvent, type PointerEvent } from 'react';
import { ExternalLink, Eye, EyeOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { SettingField } from '@atd/agent-contracts';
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
import './plugin-page-flow.css';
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
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set());
  const busy = { 'aria-disabled': pending || undefined, 'aria-busy': pending || undefined };
  // Keeps a Select closed while pending; Tab still moves focus on.
  const block = (event: KeyboardEvent | PointerEvent) => {
    if (pending && (!('key' in event) || event.key !== 'Tab')) event.preventDefault();
  };
  const change = (key: string, value: string | boolean) => {
    if (!pending) onChange(key, value);
  };
  const toggleReveal = (key: string) => {
    setRevealed((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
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
    const isRevealed = secret && revealed.has(field.key);
    const inputDisabled = disabled || secrets?.cleared.has(field.key) === true;
    const stored = secret && secrets?.isSet(field.key) === true;
    const placeholder = stored
      ? t('settings.secretStored')
      : field.control === 'text'
        ? field.placeholder
        : undefined;
    const input = (
      <Input
        id={id}
        type={
          secret
            ? isRevealed
              ? 'text'
              : 'password'
            : field.control === 'number'
              ? 'number'
              : 'text'
        }
        inputMode={field.control === 'number' ? (field.integer ? 'numeric' : 'decimal') : undefined}
        className={secret ? 'pr-8 font-mono text-xs' : undefined}
        value={text}
        disabled={inputDisabled}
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
    if (!secret) return input;
    return (
      <div className="relative flex items-center">
        {input}
        <button
          type="button"
          disabled={inputDisabled}
          aria-label={t(isRevealed ? 'settings.hideSecret' : 'settings.showSecret', {
            field: field.title,
          })}
          aria-pressed={isRevealed}
          className="absolute right-1.5 inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
          onClick={() => toggleReveal(field.key)}
        >
          {isRevealed ? (
            <EyeOff className="size-3.5" aria-hidden="true" />
          ) : (
            <Eye className="size-3.5" aria-hidden="true" />
          )}
        </button>
      </div>
    );
  };

  return fields.map((field) => {
    const id = `${idPrefix}-${field.key}`;
    const issue = issues[field.key];
    const isSecretField = field.control === 'text' && field.secret;
    const secret = isSecretField && secrets !== undefined;
    const isSet = secret && secrets.isSet(field.key);
    const isCleared = secret && secrets.cleared.has(field.key);
    const { helpUrl } = field;
    const helpLink = helpUrl ? (
      <Button
        type="button"
        variant="link"
        size="xs"
        className="-my-0.5 h-auto shrink-0 gap-1 rounded-sm border-0 px-0 py-0.5 font-normal text-link no-underline hover:underline has-data-[icon=inline-end]:pr-0"
        aria-label={t(isSecretField ? 'settings.getKeyFor' : 'settings.openHelpFor', {
          field: field.title,
        })}
        title={helpUrl}
        onClick={() => {
          const open = window.desktop?.agent?.openLink(helpUrl);
          if (open) void open.catch((error: unknown) => showErrorToast(error));
        }}
      >
        {t(isSecretField ? 'settings.getKey' : 'settings.openHelp')}
        <ExternalLink data-icon="inline-end" aria-hidden="true" />
      </Button>
    ) : null;
    const storedSecretAction =
      secret && isSet ? (
        <button
          type="button"
          disabled={disabled}
          {...busy}
          className="plugin-inline-link shrink-0"
          onClick={() => {
            if (!pending) secrets.toggle(field.key);
          }}
        >
          {isCleared ? t('settings.clearedKeep') : t('settings.savedClear')}
        </button>
      ) : null;
    return (
      // `settings-field`: stacks label row, full-width control, and quiet helper copy cleanly.
      <div key={field.key} className="settings-field">
        <div className="flex min-w-0 items-baseline justify-between gap-3">
          <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
            <Label htmlFor={id}>{field.title}</Label>
            {field.required ? (
              <span className="plugin-text-subtle text-xs">{t('settings.requiredLabel')}</span>
            ) : null}
          </div>
          {storedSecretAction || helpLink ? (
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-2.5">
              {storedSecretAction}
              {helpLink}
            </div>
          ) : null}
        </div>
        <div className="flex min-w-0 flex-col gap-1.5">
          {control(field, id, issue !== undefined)}
          {field.description ? (
            <p className="text-xs leading-4.5 wrap-anywhere text-muted-foreground">
              {field.description}
            </p>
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
