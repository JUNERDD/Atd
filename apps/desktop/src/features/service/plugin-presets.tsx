import { useTranslation } from 'react-i18next';
import { CircleAlert } from 'lucide-react';
import type { PluginPreset } from '@atd/agent-contracts';
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemTitle,
} from '@atd/ui/components/item';
import { modelText, thinkingText } from '../commands/shortcut-names';
import { useSettingsSnapshot } from '../settings/use-settings';
import { ExtensionGroup } from './extension-group';
import type { PluginPresetRow } from './plugin-preset-rows';

/**
 * A plugin's model presets, read-only: each maps to a model (an alias, a provider's model, or the
 * app default) and a reasoning level, named as a command's run settings name them. What cannot
 * apply as the plugin wrote it shows under its row; a preset not in effect says it is off. No
 * picker offers presets yet, which the note above the rows says.
 */
export function PluginPresetsGroup({
  title,
  rows,
}: {
  /** The section's accessible name; the tab names the kind. */
  title: string;
  rows: readonly PluginPresetRow[];
}) {
  const { t } = useTranslation('plugins');
  const { t: tCommands } = useTranslation('commands');
  const { t: tProviders } = useTranslation('providers');
  const aliases = useSettingsSnapshot().snapshot?.aliases;
  const mapping = ({ model, thinkingLevel }: PluginPreset) =>
    [
      model && t('presets.model', { model: modelText(model, tCommands, aliases) }),
      thinkingLevel &&
        t('presets.thinking', { level: thinkingText(thinkingLevel, tCommands, tProviders) }),
    ]
      .filter(Boolean)
      .join(' · ');
  return (
    <ExtensionGroup
      title={title}
      showTitle={false}
      empty=""
      loading={false}
      hasRows={rows.length > 0}
      status={<p className="settings-field-note">{t('presets.note')}</p>}
    >
      {rows.map(({ preset, title: name, description }) => (
        <Item asChild size="xs" key={preset.name}>
          <li>
            <ItemContent>
              <ItemTitle title={name}>{name}</ItemTitle>
              {description ? (
                <ItemDescription title={description}>{description}</ItemDescription>
              ) : null}
              {mapping(preset) ? <ItemDescription>{mapping(preset)}</ItemDescription> : null}
            </ItemContent>
            {preset.effective ? null : (
              <ItemActions className="ml-auto text-xs text-muted-foreground">
                {t('presets.off')}
              </ItemActions>
            )}
            {preset.problems.length ? (
              <ItemFooter className="settings-inline-error items-start justify-start">
                <CircleAlert aria-hidden="true" />
                <span>
                  {preset.problems
                    .map((problem) =>
                      t(`presets.problem.${problem.field}`, { value: problem.value }),
                    )
                    .join(' ')}
                </span>
              </ItemFooter>
            ) : null}
          </li>
        </Item>
      ))}
    </ExtensionGroup>
  );
}
