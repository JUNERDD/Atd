import type { ReactNode } from 'react';
import {
  AppWindow,
  Brain,
  Copy,
  FileDown,
  History,
  Pencil,
  Pin,
  Search,
  Settings,
  Share,
  TextQuote,
  Trash2,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ContributionSlotId } from '@atd/agent-contracts';
import { QUICK_COMMANDS } from '../../quick-panel/quick-commands';

/** A built-in entry as its place shows it: its icon and its title. */
export interface BuiltinIdentity {
  icon: ReactNode;
  title: string;
}

/**
 * How Interface layout names the built-ins of the slots it lists, in the words and icons their
 * places use (the `/` menu, a turn's More menu, the panel header, a session's menu). A built-in
 * this page does not know keeps its id as its title.
 */
export function useBuiltinIdentity(): (slot: ContributionSlotId, name: string) => BuiltinIdentity {
  const { t: tPanel } = useTranslation('panel');
  const { t: tTasks } = useTranslation('tasks');
  const { t: tApps } = useTranslation('apps');
  return (slot, name) => {
    if (slot === 'slash') {
      const command = QUICK_COMMANDS.find(({ id }) => id === name);
      if (command) {
        const Icon = command.icon;
        return { icon: <Icon />, title: tPanel(`quickPanel.commands.${command.id}.title`) };
      }
    }
    switch (`${slot}:${name}`) {
      case 'turnActions:copyMarkdown':
        return { icon: <TextQuote />, title: tTasks('turnActions.copyMarkdown') };
      case 'turnActions:saveMarkdown':
        return { icon: <FileDown />, title: tTasks('turnActions.saveMarkdown') };
      case 'turnActions:share':
        return { icon: <Share />, title: tTasks('turnActions.share') };
      case 'turnActions:remember':
        return { icon: <Brain />, title: tTasks('turnActions.remember') };
      case 'panelHeader:find':
        return { icon: <Search />, title: tPanel('header.find') };
      case 'panelHeader:apps':
        return { icon: <AppWindow />, title: tApps('panel.label') };
      case 'panelHeader:history':
        return { icon: <History />, title: tPanel('header.tasks') };
      case 'panelHeader:settings':
        return { icon: <Settings />, title: tPanel('header.settings') };
      case 'itemMenu:session:pin':
        return { icon: <Pin />, title: tTasks('history.pin') };
      case 'itemMenu:session:rename':
        return { icon: <Pencil />, title: tTasks('history.rename') };
      case 'itemMenu:session:copyId':
        return { icon: <Copy />, title: tTasks('history.copyId') };
      case 'itemMenu:session:delete':
        return { icon: <Trash2 />, title: tTasks('history.delete') };
      default:
        return { icon: null, title: name };
    }
  };
}
