import type { Ref } from 'react';
import { Check, Copy, Pencil } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '../../../components/icon-button';
import { PluginEntryButton } from '../../plugins/plugin-source';
import {
  pluginItems,
  runEntryOnText,
  runnableOnText,
  useSlotItems,
} from '../../plugins/slot-entries';
import { useTaskTurns } from './turn-context';
import { useCopyFeedback } from './use-copy-feedback';

/**
 * The row under a user bubble, revealed on hover or keyboard focus: Copy takes the message, Edit
 * opens it for replacement. Edit is disabled rather than left out while the message cannot be
 * edited — a run is going, or the message is still pending — so the row keeps one shape from the
 * moment the message is sent and nothing shifts when it becomes editable. The plugin entries of the
 * `userMessage` slot follow Edit, each running on the message; a prompt entry needs the
 * conversation's command opener, so a message outside one offers only the others.
 */
export function UserMessageActions({
  copyText,
  onEdit,
  editRef,
}: {
  copyText: string;
  /** Opens the editor; `null` while the message cannot be edited. */
  onEdit: (() => void) | null;
  editRef?: Ref<HTMLButtonElement>;
}) {
  const { t } = useTranslation('tasks');
  const copy = useCopyFeedback();
  const opener = useTaskTurns()?.runCommand;
  const plugins = runnableOnText(pluginItems(useSlotItems('userMessage')), opener);
  return (
    <div
      className="message-actions user-message-actions"
      data-reveal="hover"
      data-pinned={copy.pinned || undefined}
    >
      <IconButton
        label={copy.copied ? t('conversation.copied') : t('turnActions.copyMessage')}
        tooltipPinned={copy.pinned}
        onPointerLeave={copy.unpin}
        onClick={() => void copy.copy(copyText)}
      >
        {copy.copied ? <Check /> : <Copy />}
      </IconButton>
      <IconButton
        ref={editRef}
        label={t('turnActions.edit')}
        disabled={!onEdit}
        onClick={() => onEdit?.()}
      >
        <Pencil />
      </IconButton>
      {plugins.map(({ key, entry, command }) => (
        <PluginEntryButton
          key={key}
          entry={entry}
          onClick={(event) => void runEntryOnText(command, copyText, opener, event.currentTarget)}
        />
      ))}
    </div>
  );
}
