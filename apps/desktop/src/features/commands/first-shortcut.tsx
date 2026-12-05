import { keyedShortcuts } from '@atd/agent-contracts';
import { Kbd, KbdGroup } from '@atd/ui/components/kbd';
import type { CommandDefinition } from '../../client/agent/command-schema';
import { shortcutKeys } from '../../lib/shortcuts';

/**
 * The keys of the command's first shortcut that has some, or nothing. Choosing the command where
 * these keys show runs it with its own settings, which that shortcut may override; the keys only
 * say how else to start it.
 */
export function FirstShortcut({
  command,
  className,
}: {
  command: CommandDefinition;
  className?: string;
}) {
  const first = keyedShortcuts(command)[0];
  if (!first) return null;
  return (
    <KbdGroup className={className}>
      {shortcutKeys(first.accelerator, window.desktop?.platform ?? 'web').map((key, index) => (
        <Kbd key={`${index}-${key}`}>{key}</Kbd>
      ))}
    </KbdGroup>
  );
}
