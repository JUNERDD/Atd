import { useTranslation } from 'react-i18next';
import {
  SELECTION_TOOLBAR_ICON_MODES,
  SELECTION_TOOLBAR_POSITIONS,
} from '../../client/settings-contract';
import type { useSelectionToolbarSettings } from './use-selection-toolbar-settings';

import { SettingsChoiceRow } from './settings-choice-row';

/**
 * General › Selection toolbar: how the toolbar first appears. What a selection shows first (a
 * small icon that expands on a click or on hover, or the whole toolbar), whatever the activation;
 * and, only while the whole toolbar comes up at once, where it appears, since the small icon always
 * sits by the pointer. `compact` (the welcome guide) shows only the compact "Show first" row.
 */
export function SelectionToolbarAppearanceRows({
  settings,
  compact = false,
}: {
  settings: ReturnType<typeof useSelectionToolbarSettings>;
  compact?: boolean;
}) {
  const { t } = useTranslation('settings');
  const { smallIcon, position } = settings.value;
  return (
    <>
      <SettingsChoiceRow
        anchor={compact ? undefined : 'settings-selection-toolbar-small-icon'}
        title={t('selectionToolbar.smallIcon.title')}
        description={
          compact || smallIcon === 'off'
            ? undefined
            : t(`selectionToolbar.smallIcon.hints.${smallIcon}`)
        }
        label={t('selectionToolbar.smallIcon.label')}
        value={smallIcon}
        choices={SELECTION_TOOLBAR_ICON_MODES.map((mode) => ({
          value: mode,
          label: t(`selectionToolbar.smallIcon.modes.${mode}`),
        }))}
        disabled={settings.unavailable}
        pending={settings.pending}
        error={settings.errors.smallIcon}
        onChange={settings.setSmallIcon}
      />
      {!compact && smallIcon === 'off' && (
        <SettingsChoiceRow
          anchor="settings-selection-toolbar-position"
          title={t('selectionToolbar.position.title')}
          description={t(`selectionToolbar.position.hints.${position}`)}
          label={t('selectionToolbar.position.label')}
          value={position}
          choices={SELECTION_TOOLBAR_POSITIONS.map((place) => ({
            value: place,
            label: t(`selectionToolbar.position.modes.${place}`),
          }))}
          disabled={settings.unavailable}
          pending={settings.pending}
          error={settings.errors.position}
          onChange={settings.setPosition}
        />
      )}
    </>
  );
}
