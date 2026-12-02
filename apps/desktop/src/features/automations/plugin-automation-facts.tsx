import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Copy } from 'lucide-react';
import type { AutomationAction, AutomationItem } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import { Card } from '@atd/ui/components/card';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@atd/ui/components/item';
import type { CommandDefinition } from '../../client/agent/command-schema';
import { FieldError } from '../commands/field-error';
import { SettingsGroup } from '../settings/settings-group';
import { problemWords, triggerNames, triggerWords } from './automation-words';
import { TRIGGER_ERROR_ID } from './trigger-fields';
import type { TriggerPreview } from './use-automations';

/**
 * What a plugin's automation takes from its plugin, read-only above the settings its person
 * chooses: its name, when it runs and what it does, with the plugin named and Duplicate as
 * personal automation, the way to change any of them. A trigger problem the service's preview
 * reports shows here, where Save points when the service would refuse it.
 */
export function PluginAutomationFacts({
  item,
  automations,
  commands,
  preview,
  onDuplicate,
}: {
  item: AutomationItem;
  automations: readonly AutomationItem[] | null;
  commands: readonly CommandDefinition[];
  preview: TriggerPreview;
  onDuplicate: (item: AutomationItem) => void;
}) {
  const { t, i18n } = useTranslation('automations');
  const { automation } = item;
  const names = triggerNames(automations);
  const facts = [
    { key: 'name', title: t('editor.name'), value: automation.name },
    {
      key: 'trigger',
      title: t('trigger.title'),
      value: triggerWords(automation.trigger, names, t, i18n.language),
    },
    { key: 'action', title: t('action.title'), value: actionWords(automation.action, commands, t) },
  ];
  const problem = preview.preview?.problem;
  return (
    <SettingsGroup
      id="automation-plugin"
      title={t('plugin.title')}
      description={t('plugin.description', { name: automation.plugin?.pluginName ?? '' })}
      action={
        <Button variant="outline" size="sm" onClick={() => onDuplicate(item)}>
          <Copy data-icon="inline-start" />
          {t('list.duplicateToPersonal')}
        </Button>
      }
    >
      <Card size="sm" className="settings-card">
        <ItemGroup>
          {facts.map((fact) => (
            <Item key={fact.key} asChild size="sm" className="settings-card-row">
              <li>
                <ItemContent className="min-w-0">
                  <ItemTitle>{fact.title}</ItemTitle>
                  <ItemDescription className="break-words whitespace-pre-wrap">
                    {fact.value}
                  </ItemDescription>
                </ItemContent>
              </li>
            </Item>
          ))}
        </ItemGroup>
      </Card>
      {problem && <FieldError id={TRIGGER_ERROR_ID}>{problemWords(problem, t)}</FieldError>}
    </SettingsGroup>
  );
}

/** The action in words: a prompt's text, or the command it runs with its input. */
function actionWords(
  action: AutomationAction,
  commands: readonly CommandDefinition[],
  t: TFunction<'automations'>,
): string {
  switch (action.kind) {
    case 'prompt':
      return action.prompt;
    case 'command': {
      const name =
        commands.find(({ id }) => id === action.commandId)?.name ?? t('action.deletedCommand');
      return action.input ? t('plugin.commandInput', { name, input: action.input }) : name;
    }
    case 'consolidateMemory':
      return t('action.kinds.consolidateMemory');
  }
}
