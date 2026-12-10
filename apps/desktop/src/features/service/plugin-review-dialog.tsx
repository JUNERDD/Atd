import { useState } from 'react';
import { CircleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PluginPermissionsOverview, PluginSummary } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@atd/ui/components/dialog';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { messageOf } from '../../lib/errors';
import { ExtensionLoadError } from './extension-detail-fields';
import { PluginReviewChangeList } from './plugin-review-changes';
import { summarizeReviewScope, type PluginReviewStatus } from './plugin-review-model';
import { usePluginConsentMutations } from './use-plugin-consents';

function ReviewDialogBody({
  plugin,
  review,
  name,
  connected,
  overview,
  failed,
  accepting,
  onAcceptingChange,
  onRetry,
  onClose,
}: {
  plugin: PluginSummary;
  review: PluginReviewStatus;
  name: string;
  connected: boolean;
  overview: PluginPermissionsOverview | null;
  failed: boolean;
  accepting: boolean;
  onAcceptingChange: (busy: boolean) => void;
  onRetry: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation('plugins');
  const mutations = usePluginConsentMutations();
  const [error, setError] = useState('');
  const summary = summarizeReviewScope(review, overview?.changes);
  const title = summary.hasCapabilityExpansion
    ? t('consent.review.dialogPermissionsTitle', { name })
    : t('consent.review.dialogContentTitle', { name });
  const canAccept = Boolean(connected && !accepting && plugin.revision && overview);

  async function accept() {
    if (!plugin.revision || !overview) return;
    onAcceptingChange(true);
    setError('');
    try {
      await mutations.acceptReview({
        id: plugin.id,
        revision: plugin.revision,
        permissionsHash: review.permissionsHash,
      });
      onClose();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      onAcceptingChange(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle className="text-pretty whitespace-normal">{title}</DialogTitle>
        <DialogDescription className="text-pretty whitespace-normal">
          {t('consent.review.dialogDescription', { name })}
        </DialogDescription>
      </DialogHeader>
      <ScrollArea className="panel-dialog-scroll" gutter="stable" scrollShadow>
        <div className="panel-dialog-body overflow-x-clip">
          {overview ? (
            <PluginReviewChangeList changes={overview.changes} counts={plugin.counts} />
          ) : failed ? (
            <ExtensionLoadError message={t('consent.section.loadFailed')} onRetry={onRetry} />
          ) : (
            <p className="text-xs text-muted-foreground">{t('consent.review.loading')}</p>
          )}
          {error ? (
            <p className="settings-inline-error" role="alert">
              <CircleAlert aria-hidden="true" />
              <span>{error}</span>
            </p>
          ) : null}
        </div>
      </ScrollArea>
      <DialogFooter>
        <Button type="button" variant="outline" disabled={accepting} onClick={onClose}>
          {t('consent.review.notNow')}
        </Button>
        <Button
          type="button"
          disabled={!canAccept}
          aria-busy={accepting || undefined}
          onClick={() => void accept()}
        >
          {accepting ? t('consent.review.accepting') : t('consent.review.accept')}
        </Button>
      </DialogFooter>
    </>
  );
}

/**
 * Focused macOS glass sheet (`panel-dialog`) for reviewing scope expansions after a plugin update:
 * keeps the plugin page calm while isolating the security decision, and returns to the page with
 * the quiet notice strip intact whenever the user chooses "Not now" or dismisses with Escape.
 */
export function PluginReviewDialog({
  open,
  plugin,
  review,
  name,
  connected,
  overview,
  failed,
  onRetry,
  onClose,
}: {
  open: boolean;
  plugin: PluginSummary;
  review: PluginReviewStatus | null;
  name: string;
  connected: boolean;
  overview: PluginPermissionsOverview | null;
  failed: boolean;
  onRetry: () => void;
  onClose: () => void;
}) {
  const [accepting, setAccepting] = useState(false);
  const shown = open && review !== null;
  return (
    <Dialog
      open={shown}
      onOpenChange={(next) => {
        if (!next && !accepting) onClose();
      }}
    >
      <DialogContent material="backdrop" className="panel-dialog">
        {shown ? (
          <ReviewDialogBody
            key={`${plugin.id}\n${review.permissionsHash}`}
            plugin={plugin}
            review={review}
            name={name}
            connected={connected}
            overview={overview}
            failed={failed}
            accepting={accepting}
            onAcceptingChange={setAccepting}
            onRetry={onRetry}
            onClose={onClose}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
