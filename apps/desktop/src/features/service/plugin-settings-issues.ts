import { useTranslation } from 'react-i18next';
import type { SettingIssue } from './plugin-settings-draft';

/** Words a field's issue in the UI language. */
export function useSettingIssueText(): (issue: SettingIssue) => string {
  const { t } = useTranslation('plugins');
  return (issue) => {
    if (issue.kind === 'required') return t('settings.issues.required');
    if (issue.kind === 'number')
      return issue.integer ? t('settings.issues.integer') : t('settings.issues.number');
    const { keyword, limit } = issue.problem;
    if (limit !== undefined)
      switch (keyword) {
        case 'minimum':
          return t('settings.issues.minimum', { limit });
        case 'exclusiveMinimum':
          return t('settings.issues.exclusiveMinimum', { limit });
        case 'maximum':
          return t('settings.issues.maximum', { limit });
        case 'exclusiveMaximum':
          return t('settings.issues.exclusiveMaximum', { limit });
        case 'minLength':
          return t('settings.issues.minLength', { count: limit });
        case 'maxLength':
          return t('settings.issues.maxLength', { count: limit });
      }
    if (keyword === 'pattern' || keyword === 'format') return t('settings.issues.format');
    return t('settings.issues.invalid');
  };
}
