import {
  AppWindow,
  Blocks,
  BookOpen,
  Bot,
  Brain,
  Command,
  PackagePlus,
  Plug,
  Plus,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@atd/ui/components/dropdown-menu';

/**
 * What Create makes: a plugin or an app (built by the agent in the task panel), or an item in
 * Personal; commands open the Commands section's own editor.
 */
export type PersonalCreateKind =
  | 'plugin'
  | 'skill'
  | 'agent'
  | 'mcp'
  | 'command'
  | 'memory'
  | 'app';

/**
 * The Extensions heading's Add menu: Install plugin (a folder, Git repository or npm package), then
 * the Create group: a plugin (Create with AI, whose `create-plugin` skill builds and publishes it
 * from the task panel), things in Personal: a skill (Create with AI), a subagent or MCP server
 * (their forms, which also offer Create with AI), a command (the Commands section), a memory
 * (Create with AI, as the Memory section offers), and an app (the task panel's Create app, as the
 * Apps filter's empty list offers). The group is labeled in place rather than nested, so every
 * choice stays one step away at any window width.
 */
export function ExtensionAddMenu({
  disabled,
  onInstall,
  onCreate,
}: {
  disabled: boolean;
  onInstall: () => void;
  onCreate: (kind: PersonalCreateKind) => void;
}) {
  const { t } = useTranslation('settings');
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" disabled={disabled}>
          <Plus data-icon="inline-start" />
          {t('extensions.plugins.add')}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={onInstall}>
          <PackagePlus />
          {t('extensions.plugins.installPlugin')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t('extensions.plugins.createGroup')}</DropdownMenuLabel>
          <DropdownMenuItem onSelect={() => onCreate('plugin')}>
            <Blocks />
            {t('extensions.plugins.create.plugin')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onCreate('skill')}>
            <BookOpen />
            {t('extensions.plugins.create.skill')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onCreate('agent')}>
            <Bot />
            {t('extensions.plugins.create.agent')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onCreate('mcp')}>
            <Plug />
            {t('extensions.plugins.create.mcp')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onCreate('command')}>
            <Command />
            {t('extensions.plugins.create.command')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onCreate('memory')}>
            <Brain />
            {t('extensions.plugins.create.memory')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onCreate('app')}>
            <AppWindow />
            {t('extensions.plugins.create.app')}
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
