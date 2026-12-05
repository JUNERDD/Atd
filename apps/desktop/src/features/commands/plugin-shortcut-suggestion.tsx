import { useTranslation } from 'react-i18next';
import { CircleAlert } from 'lucide-react';
import type { PluginShortcutSuggestion as Suggestion } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import { Card } from '@atd/ui/components/card';
import { Kbd, KbdGroup } from '@atd/ui/components/kbd';
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemGroup,
  ItemTitle,
} from '@atd/ui/components/item';
import type { CommandDefinition } from '../../client/agent/command-schema';
import { shortcutProblem } from '../../client/agent/shortcut-validation';
import type { SettingsSnapshot } from '../../client/settings-contract';
import { shortcutKeys } from '../../lib/shortcuts';
import { SettingsGroup } from '../settings/settings-group';
import { shortcutProblemText } from './command-problem';
import { useShortcutContext } from './use-command-problems';
import { usePluginShortcutSuggestion } from './use-plugin-shortcut-suggestion';
import { useShortcutNames } from './shortcut-names';

const GROUP_ID = 'plugin-shortcut';

/**
 * Why the suggested keys cannot be used now, in the app's language, or '': keys the shell cannot
 * register, or keys an app action, the selection toolbar or another shortcut holds, checked as a
 * command save checks them. Accepted keys hold their place whether or not the command is on.
 */
function useSuggestionProblem(
  command: CommandDefinition,
  suggestion: Suggestion | null,
  settings: SettingsSnapshot | null,
): string {
  const { t } = useTranslation('commands');
  const { t: tSettings } = useTranslation('settings');
  const names = useShortcutNames();
  const context = useShortcutContext(settings);
  if (!suggestion?.suggested || suggestion.state === 'accepted') return '';
  const shortcut = { id: GROUP_ID, accelerator: suggestion.suggested, name: '', arguments: {} };
  const candidate = { ...command, enabled: true, shortcuts: [shortcut] };
  const problem = shortcutProblem(candidate, shortcut, context);
  return problem
    ? shortcutProblemText(problem, {
        t,
        tSettings,
        names,
        command: candidate,
        commands: context.commands,
      })
    : '';
}

/**
 * A plugin command's suggested shortcut, on the command's page, as one row in the anatomy of the
 * command's shortcut rows: what the suggestion is and what was decided, its keys, and the
 * decision's actions. Nothing registers until the person uses the keys; dismissing is remembered,
 * and removing accepted keys gives them back. Renders nothing when the plugin suggests no keys.
 */
export function PluginShortcutSuggestion({
  command,
  settings,
}: {
  command: CommandDefinition;
  settings: SettingsSnapshot | null;
}) {
  const { t } = useTranslation('plugins');
  const { suggestion, decide, pending, error } = usePluginShortcutSuggestion(command.id);
  const problem = useSuggestionProblem(command, suggestion, settings);
  if (!suggestion) return null;
  const plugin = suggestion.pluginId;
  const keys = suggestion.accepted?.accelerator ?? suggestion.suggested ?? '';
  const platform = window.desktop?.platform ?? 'web';
  const shown = error || problem;
  const errorId = `${GROUP_ID}-error`;
  const use = (
    <Button
      size="sm"
      variant={suggestion.state === 'offered' ? 'default' : 'outline'}
      disabled={Boolean(problem)}
      aria-busy={pending || undefined}
      aria-describedby={problem ? errorId : undefined}
      onClick={() => decide('accept')}
    >
      {t('shortcutSuggestion.use')}
    </Button>
  );
  return (
    <SettingsGroup
      id={GROUP_ID}
      title={t('shortcutSuggestion.title')}
      description={t('shortcutSuggestion.description', { plugin })}
    >
      <Card size="sm" className="settings-card">
        <ItemGroup aria-labelledby={`${GROUP_ID}-title`}>
          <Item asChild size="sm" className="settings-card-row">
            <li>
              <ItemContent className="min-w-[min(120px,100%)]">
                <ItemTitle className="whitespace-normal">
                  {t(`shortcutSuggestion.state.${suggestion.state}.title`, { plugin })}
                </ItemTitle>
                <ItemDescription className="whitespace-normal">
                  {t(`shortcutSuggestion.state.${suggestion.state}.description`, { plugin })}
                </ItemDescription>
              </ItemContent>
              <ItemActions className="ml-auto">
                <KbdGroup>
                  {shortcutKeys(keys, platform).map((key, index) => (
                    <Kbd key={`${index}-${key}`}>{key}</Kbd>
                  ))}
                </KbdGroup>
                {suggestion.state === 'offered' && (
                  <Button
                    size="sm"
                    variant="outline"
                    aria-busy={pending || undefined}
                    onClick={() => decide('decline')}
                  >
                    {t('shortcutSuggestion.dismiss')}
                  </Button>
                )}
                {suggestion.state === 'accepted' ? (
                  <Button
                    size="sm"
                    variant="outline"
                    aria-busy={pending || undefined}
                    onClick={() => decide('decline')}
                  >
                    {t('shortcutSuggestion.remove')}
                  </Button>
                ) : (
                  use
                )}
              </ItemActions>
              {shown && (
                <ItemFooter
                  id={errorId}
                  role="alert"
                  className="settings-inline-error items-start justify-start"
                >
                  <CircleAlert aria-hidden="true" />
                  <span>{shown}</span>
                </ItemFooter>
              )}
            </li>
          </Item>
        </ItemGroup>
      </Card>
    </SettingsGroup>
  );
}
