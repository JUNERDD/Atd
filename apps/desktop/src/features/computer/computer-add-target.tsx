import { AppWindow, Globe, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@atd/ui/components/dropdown-menu';
import type { TargetKind } from './computer-target-words';

interface AddTargetProps {
  offline: boolean;
  browserInstalled: boolean;
  onAdd: (kind: TargetKind) => void;
}

export function AddTargetMenu({ offline, browserInstalled, onAdd }: AddTargetProps) {
  const { t } = useTranslation('settings');
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" disabled={offline} data-settings-anchor="computer-add">
          <Plus data-icon="inline-start" />
          {t('computer.targets.add')}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => onAdd('application')}>
          <AppWindow />
          {t('computer.targets.kind.application')}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!browserInstalled} onSelect={() => onAdd('browser')}>
          <Globe />
          {t('computer.targets.kind.browser')}
          {!browserInstalled && (
            <span className="ml-auto pl-2 text-xs">{t('computer.targets.needsEngine')}</span>
          )}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
