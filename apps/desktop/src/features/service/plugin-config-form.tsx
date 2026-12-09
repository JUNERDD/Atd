import { useId, useState } from 'react';
import { CircleAlert, Eye, EyeOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PluginConfigRequest, PluginDetail } from '@atd/agent-contracts';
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
import { useSettingsUnsavedChanges } from '../settings/settings-unsaved-changes';
import './plugin-page-flow.css';
import type { PluginResult } from './use-plugin-mutations';

type ConfigOption = PluginDetail['userConfig'][number];
type Draft = Record<string, string | boolean>;
type Values = PluginConfigRequest['values'];

/** Text fields hold what is typed; switches their state; a secret field only a new value. */
function initialDraft(detail: PluginDetail): Draft {
  return Object.fromEntries(
    detail.userConfig.map((option) => {
      const value = detail.config[option.key]?.value ?? option.default;
      if (option.type === 'boolean') return [option.key, value === true];
      return [option.key, option.sensitive || value === undefined ? '' : String(value)];
    }),
  );
}

function toggleSetKey(current: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(current);
  if (!next.delete(key)) next.add(key);
  return next;
}

/** Whether the draft still holds what the plugin's stored configuration gives. */
function sameDraft(draft: Draft, saved: Draft): boolean {
  return Object.keys(saved).every((key) => draft[key] === saved[key]);
}

/**
 * The values a Claude plugin asks for (`userConfig`), rendered under Scheme A's flat
 * `.plugin-flow-group` without a redundant section heading: text/number/choice fields with quiet
 * inline secret actions + eye toggle, boolean switches as horizontal `.plugin-flow-row`s, and a
 * `.plugin-flow-footer-row` with compact `sm` Save.
 */
export function PluginConfigForm({
  detail,
  disabled,
  pending,
  onSave,
}: {
  detail: PluginDetail;
  /** No service to save to: the form cannot work at all. */
  disabled: boolean;
  /** A write for the plugin is running: Save keeps its focus but ignores presses. */
  pending: boolean;
  onSave: (values: Values) => Promise<PluginResult<PluginDetail>>;
}) {
  const { t } = useTranslation('settings');
  const formId = useId();
  const [draft, setDraftState] = useState(() => initialDraft(detail));
  const [saved, setSaved] = useState(false);
  const setDraft = (next: Draft) => {
    setDraftState(next);
    setSaved(false);
  };
  const [cleared, setCleared] = useState<ReadonlySet<string>>(new Set());
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set());
  useSettingsUnsavedChanges(cleared.size > 0 || !sameDraft(draft, initialDraft(detail)));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');

  const regularOptions = detail.userConfig.filter((option) => option.type !== 'boolean');
  const switchOptions = detail.userConfig.filter((option) => option.type === 'boolean');

  function collect(): { values: Values; errors: Record<string, string> } {
    const values: Values = {};
    const found: Record<string, string> = {};
    for (const option of detail.userConfig) {
      const raw = draft[option.key];
      const isSet = detail.config[option.key]?.set === true;
      if (typeof raw === 'boolean') {
        values[option.key] = raw;
        continue;
      }
      const text = (raw ?? '').trim();
      if (option.sensitive && cleared.has(option.key)) {
        if (option.required) found[option.key] = t('extensions.plugins.config.required');
        else values[option.key] = null;
      } else if (!text) {
        if (option.required && !(option.sensitive && isSet))
          found[option.key] = t('extensions.plugins.config.required');
        else if (!option.sensitive) values[option.key] = null;
      } else if (option.type !== 'number') {
        values[option.key] = text;
      } else {
        const number = Number(text);
        const outside =
          (option.min !== undefined && number < option.min) ||
          (option.max !== undefined && number > option.max);
        if (!Number.isFinite(number) || outside)
          found[option.key] = t('extensions.plugins.config.invalidNumber');
        else values[option.key] = number;
      }
    }
    return { values, errors: found };
  }

  function submit() {
    const { values, errors: found } = collect();
    setErrors(found);
    setFormError('');
    setSaved(false);
    const first = detail.userConfig.find((option) => found[option.key]);
    if (first) {
      document.getElementById(`${formId}-${first.key}`)?.focus();
      return;
    }
    void onSave(values).then((result) => {
      if (!result.ok) {
        setFormError(result.error);
        return;
      }
      setDraftState(initialDraft(result.value));
      setCleared(new Set());
      setSaved(true);
    });
  }

  const busy = {
    'aria-disabled': pending || undefined,
    'aria-busy': pending || undefined,
  };
  const block = (event: { key?: string; preventDefault: () => void }) => {
    if (pending && event.key !== 'Tab') event.preventDefault();
  };

  const control = (option: ConfigOption, id: string, invalid: boolean) => {
    const value = draft[option.key];
    const text = typeof value === 'string' ? value : '';
    if (option.options?.length) {
      return (
        <Select
          {...(text ? { value: text } : {})}
          disabled={disabled}
          onValueChange={(next) => {
            if (!pending) setDraft({ ...draft, [option.key]: next });
          }}
        >
          <SelectTrigger
            id={id}
            {...busy}
            className="w-full aria-disabled:opacity-50"
            aria-invalid={invalid}
            onPointerDown={block}
            onKeyDown={block}
          >
            <SelectValue placeholder={t('extensions.plugins.config.choose')} />
          </SelectTrigger>
          <SelectContent>
            {option.options.map((choice) => (
              <SelectItem key={choice} value={choice}>
                {choice}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
    }
    const isSet = detail.config[option.key]?.set === true;
    const isRevealed = revealed.has(option.key);
    const inputType = option.sensitive
      ? isRevealed
        ? 'text'
        : 'password'
      : option.type === 'number'
        ? 'number'
        : 'text';
    const input = (
      <Input
        id={id}
        type={inputType}
        inputMode={option.type === 'number' ? 'decimal' : undefined}
        className={option.sensitive ? 'pr-9 font-mono text-xs' : undefined}
        value={text}
        disabled={disabled || cleared.has(option.key)}
        readOnly={pending}
        aria-busy={pending || undefined}
        autoComplete="off"
        spellCheck={false}
        placeholder={
          option.sensitive && isSet ? t('extensions.plugins.config.replaceSecret') : undefined
        }
        aria-invalid={invalid}
        aria-describedby={invalid ? `${id}-error` : undefined}
        onChange={(event) => setDraft({ ...draft, [option.key]: event.target.value })}
      />
    );
    if (!option.sensitive) return input;
    return (
      <div className="relative flex items-center">
        {input}
        <button
          type="button"
          className="absolute right-2 inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none disabled:opacity-45"
          disabled={disabled || cleared.has(option.key)}
          aria-label={t(
            isRevealed
              ? 'extensions.plugins.config.hideSecret'
              : 'extensions.plugins.config.showSecret',
          )}
          onClick={() => setRevealed((current) => toggleSetKey(current, option.key))}
        >
          {isRevealed ? (
            <EyeOff className="size-3.5" aria-hidden />
          ) : (
            <Eye className="size-3.5" aria-hidden />
          )}
        </button>
      </div>
    );
  };

  const errorNode = formError ? (
    <p role="alert" className="settings-inline-error">
      <CircleAlert aria-hidden />
      <span>{formError}</span>
    </p>
  ) : null;

  return (
    <form
      id={formId}
      className="plugin-flow-group"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled && !pending) submit();
      }}
    >
      {regularOptions.length > 0 ? (
        <div className="plugin-flow-fields">
          {regularOptions.map((option) => {
            const id = `${formId}-${option.key}`;
            const error = errors[option.key];
            const isSet = detail.config[option.key]?.set === true;
            const isCleared = cleared.has(option.key);
            return (
              <div key={option.key} className="settings-field">
                <div className="flex min-w-0 items-baseline justify-between gap-3">
                  <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                    <Label htmlFor={id}>{option.title || option.key}</Label>
                    {option.required ? (
                      <span className="plugin-text-subtle text-xs">
                        {t('extensions.plugins.config.requiredLabel')}
                      </span>
                    ) : null}
                  </div>
                  {option.sensitive && isSet ? (
                    <button
                      type="button"
                      className="plugin-inline-link shrink-0 text-xs"
                      disabled={disabled || pending}
                      onClick={() => {
                        if (pending) return;
                        setCleared((current) => toggleSetKey(current, option.key));
                        setDraft({ ...draft, [option.key]: '' });
                      }}
                    >
                      {isCleared
                        ? t('extensions.plugins.config.keep')
                        : `${t('extensions.plugins.config.set')} · ${t('extensions.plugins.config.clear')}`}
                    </button>
                  ) : null}
                </div>
                {control(option, id, Boolean(error))}
                {option.description ? (
                  <p className="text-xs leading-4.5 wrap-anywhere text-muted-foreground">
                    {option.description}
                  </p>
                ) : null}
                {error ? (
                  <p id={`${id}-error`} role="alert" className="text-xs text-destructive">
                    {error}
                  </p>
                ) : null}
              </div>
            );
          })}
          {errorNode ? <div className="plugin-flow-fields-error">{errorNode}</div> : null}
        </div>
      ) : null}
      {switchOptions.map((option) => {
        const id = `${formId}-${option.key}`;
        return (
          <div key={option.key} className="plugin-flow-row">
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <Label htmlFor={id} className="text-sm font-medium text-foreground">
                {option.title || option.key}
              </Label>
              {option.description ? (
                <p className="text-xs wrap-anywhere text-muted-foreground">{option.description}</p>
              ) : null}
            </div>
            <Switch
              id={id}
              {...busy}
              className="aria-disabled:opacity-50"
              checked={draft[option.key] === true}
              disabled={disabled}
              onCheckedChange={(next) => {
                if (!pending) setDraft({ ...draft, [option.key]: next });
              }}
            />
          </div>
        );
      })}
      {regularOptions.length === 0 && errorNode ? (
        <div className="plugin-flow-row">{errorNode}</div>
      ) : null}
      <div className="plugin-flow-footer-row">
        <output className="plugin-text-subtle text-xs">
          {saved ? t('extensions.plugins.config.saved') : ''}
        </output>
        <Button
          type="submit"
          size="sm"
          disabled={disabled}
          aria-disabled={pending || undefined}
          aria-busy={pending || undefined}
          className="aria-disabled:opacity-50"
        >
          {t('extensions.plugins.config.save')}
        </Button>
      </div>
    </form>
  );
}
