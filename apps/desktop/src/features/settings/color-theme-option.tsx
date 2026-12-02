import { useId, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { Blocks, CircleAlert } from 'lucide-react';
import type { PluginThemeDefinition } from '@atd/agent-contracts';
import { Badge } from '@atd/ui/components/badge';
import { Item, ItemContent, ItemDescription, ItemTitle } from '@atd/ui/components/item';
import { Label } from '@atd/ui/components/label';
import { RadioGroupItem } from '@atd/ui/components/radio-group';
import { themeSwatch } from '../../theme/plugin-theme/preview';
import { MINIMUM_TEXT_CONTRAST } from '../../theme/plugin-theme/contrast';
import type { ColorThemeOption, ColorThemeProblem } from './color-theme-options';

const APPEARANCES = ['light', 'dark'] as const;
const NO_TOKENS: PluginThemeDefinition = {};

/** A theme's light and dark page in miniature: its background, text, secondary text and button. */
function ThemePreview({ definition }: { definition: PluginThemeDefinition }) {
  return (
    <span className="color-theme-preview" aria-hidden="true">
      {APPEARANCES.map((appearance) => {
        const swatch = themeSwatch(definition[appearance], appearance);
        return (
          <span
            key={appearance}
            className="color-theme-swatch"
            // The theme's colors as data: color-theme.css paints the swatch from them.
            style={
              {
                '--theme-swatch-background': swatch.background,
                '--theme-swatch-foreground': swatch.foreground,
                '--theme-swatch-secondary': swatch.secondary,
                '--theme-swatch-primary': swatch.primary,
                '--theme-swatch-border': swatch.border,
              } as CSSProperties
            }
          >
            <span className="color-theme-swatch-text" />
            <span className="color-theme-swatch-secondary" />
            <span className="color-theme-swatch-primary" />
          </span>
        );
      })}
    </span>
  );
}

/** Why the option cannot be chosen, in the words of the check that refused it. */
function useProblemText(problem: ColorThemeProblem | null): string | null {
  const { t } = useTranslation('settings');
  const { t: tPlugins } = useTranslation('plugins');
  if (!problem) return null;
  switch (problem.kind) {
    case 'contrast': {
      const values = { ratio: problem.ratio.toFixed(1), minimum: MINIMUM_TEXT_CONTRAST };
      return problem.appearance === 'dark'
        ? t('colorTheme.reason.contrastDark', values)
        : t('colorTheme.reason.contrastLight', values);
    }
    case 'off':
      return tPlugins('themes.off');
    case 'invalid':
      return tPlugins('themes.invalid');
    case 'missing':
      return tPlugins('themes.missing');
  }
}

/**
 * One radio of General › Color theme: the radio, the title with the plugin it comes from (none for
 * the built-in theme), why it cannot be chosen when it cannot, and its light and dark previews,
 * which wrap below the text on a narrow window. The whole row chooses it; a theme that cannot be
 * chosen is disabled, its previews faded.
 */
export function ColorThemeOptionRow({ option }: { option: ColorThemeOption }) {
  const { t } = useTranslation('settings');
  const ids = useId();
  const problem = useProblemText(option.problem);
  const { plugin } = option;
  const description = plugin ? null : t('colorTheme.default.description');
  const definition = plugin ? plugin.definition : NO_TOKENS;
  const describedBy = [
    plugin && `${ids}-source`,
    description && `${ids}-description`,
    problem && `${ids}-reason`,
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <Item size="sm" className="settings-card-row color-theme-option items-start gap-y-2.5">
      <span className="color-theme-radio">
        <RadioGroupItem
          id={`${ids}-radio`}
          value={option.value}
          disabled={option.problem !== null}
          aria-labelledby={`${ids}-title`}
          aria-describedby={describedBy || undefined}
        />
      </span>
      <Label htmlFor={`${ids}-radio`} className="color-theme-label">
        <ItemContent className="gap-1">
          <ItemTitle id={`${ids}-title`} className="whitespace-normal">
            {plugin ? plugin.title : t('colorTheme.default.title')}
          </ItemTitle>
          <div className="color-theme-meta">
            {plugin && (
              <Badge
                id={`${ids}-source`}
                variant="secondary"
                className="max-w-32"
                title={plugin.pluginName}
              >
                <Blocks data-icon="inline-start" aria-hidden="true" />
                <span className="truncate">{plugin.pluginName}</span>
              </Badge>
            )}
            {description && (
              <ItemDescription id={`${ids}-description`} className="whitespace-normal">
                {description}
              </ItemDescription>
            )}
          </div>
          {problem && (
            <p id={`${ids}-reason`} className="settings-inline-error color-theme-reason">
              <CircleAlert aria-hidden="true" />
              <span>{problem}</span>
            </p>
          )}
        </ItemContent>
      </Label>
      {definition && <ThemePreview definition={definition} />}
    </Item>
  );
}
