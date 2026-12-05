import { useId } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { ChevronRight } from 'lucide-react';
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from '@atd/ui/components/item';
import type { SettingsSnapshot } from '../../client/settings-contract';
import { useThemeChoice } from '../../theme/plugin-theme/apply';
import type { ThemeChoice } from '../../theme/plugin-theme/derive';
import '../../components/open-row.css';

/** What the row says is chosen, and that the default colors show when it cannot apply. */
function summarize(t: TFunction<'settings'>, choice: ThemeChoice): string {
  switch (choice.kind) {
    case 'builtin':
      return t('colorTheme.default.title');
    case 'loading':
      return t('colorTheme.summary.loading');
    case 'applied':
      return t('colorTheme.summary.applied', {
        title: choice.theme.title,
        plugin: choice.theme.pluginName,
      });
    case 'unavailable':
    case 'contrast':
      return t('colorTheme.summary.unavailable', { title: choice.theme.title });
    case 'missing':
      return t('colorTheme.summary.unavailable', {
        title: choice.name.slice(choice.name.indexOf(':') + 1),
      });
  }
}

/**
 * General › Appearance: the color theme as one row that opens its sub-page (`ColorThemePage`). A
 * button fills the row (`open-row`), as on the panel background's row; the description names the
 * chosen theme and its plugin.
 */
export function ColorThemeRow({
  snapshot,
  onOpen,
}: {
  snapshot: SettingsSnapshot | null;
  onOpen: () => void;
}) {
  const { t } = useTranslation('settings');
  const choice = useThemeChoice(snapshot);
  const ids = useId();
  return (
    <Item asChild size="sm" className="settings-card-row settings-panel-summary open-row">
      <li data-settings-anchor="settings-color-theme">
        <button
          type="button"
          className="open-row-button"
          aria-labelledby={`${ids}-title`}
          aria-describedby={`${ids}-summary`}
          onClick={onOpen}
        />
        <ItemContent>
          <ItemTitle id={`${ids}-title`} className="whitespace-normal">
            {t('colorTheme.title')}
          </ItemTitle>
          <ItemDescription id={`${ids}-summary`} className="whitespace-normal">
            {summarize(t, choice)}
          </ItemDescription>
        </ItemContent>
        <ItemActions className="ml-auto">
          <ChevronRight className="settings-panel-chevron" aria-hidden="true" />
        </ItemActions>
      </li>
    </Item>
  );
}
