import { useTranslation } from 'react-i18next';
import { Copy, Sparkles } from 'lucide-react';
import { Button } from '@atd/ui/components/button';
import { BarAction } from '../../components/bar-action';
import { useActionFooter } from '../../components/use-overlay-footer';
import { useCommandAiSession } from './use-command-ai-session';

/**
 * The command editor's action bar over the bottom of its page. A plugin's prompt command offers
 * Duplicate to Personal only (its page is read-only); the user's own command offers Create or Edit
 * with AI, which hands the work to a fresh panel session, then Cancel and Save. While a save is in
 * flight every action stays focusable but does nothing.
 */
export function CommandEditorFooter({
  commandId,
  plugin,
  pending,
  saved,
  onDuplicate,
  onCancel,
  onSave,
}: {
  commandId: string;
  /** The command belongs to a plugin: the bar offers its Personal copy instead. */
  plugin: boolean;
  pending: boolean;
  /** The command was saved before (a revision exists): Edit and Save changes, not Create. */
  saved: boolean;
  onDuplicate: () => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  const { t } = useTranslation('commands');
  const footerRef = useActionFooter<HTMLElement>();
  const startSession = useCommandAiSession();
  return (
    <footer ref={footerRef} className="editor-footer overlay-footer">
      {plugin ? (
        <div>
          <BarAction
            variant="glass"
            icon={<Copy data-icon="inline-start" />}
            label={t('list.duplicateToPersonal')}
            onClick={onDuplicate}
          />
        </div>
      ) : (
        <>
          <BarAction
            type="button"
            variant="glass"
            disabled={!window.desktop?.settings}
            aria-disabled={pending || undefined}
            className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
            icon={<Sparkles data-icon="inline-start" />}
            label={saved ? t('session.triggerEdit') : t('session.trigger')}
            onClick={() => {
              if (!pending) void startSession(saved ? commandId : null);
            }}
          />
          <div>
            <Button
              variant="glass"
              aria-disabled={pending || undefined}
              className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
              onClick={() => {
                if (!pending) onCancel();
              }}
            >
              {t('common.cancel')}
            </Button>
            <Button
              aria-disabled={pending || undefined}
              aria-busy={pending || undefined}
              className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
              onClick={onSave}
            >
              {pending ? t('editor.saving') : saved ? t('editor.saveChanges') : t('editor.create')}
            </Button>
          </div>
        </>
      )}
    </footer>
  );
}
