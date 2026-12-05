import { useTranslation } from 'react-i18next';
import { Input } from '@atd/ui/components/input';
import { Label } from '@atd/ui/components/label';
import { FieldError } from '../commands/field-error';
import { errorId } from './use-automation-problems';

/** The id of the name input, which a reload focuses first. */
export const NAME_INPUT_ID = 'automation-name';

/** The automation's name, with the problem Save found in it underneath. */
export function NameField({
  name,
  error,
  onChange,
}: {
  name: string;
  /** The field's problem in the app's language; empty when it has none. */
  error: string;
  onChange: (name: string) => void;
}) {
  const { t } = useTranslation('automations');
  return (
    <div className="settings-field">
      <Label htmlFor={NAME_INPUT_ID}>{t('editor.name')}</Label>
      <Input
        id={NAME_INPUT_ID}
        value={name}
        maxLength={120}
        placeholder={t('editor.namePlaceholder')}
        aria-invalid={Boolean(error) || undefined}
        aria-describedby={error ? errorId('name') : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {error && <FieldError id={errorId('name')}>{error}</FieldError>}
    </div>
  );
}
