import { useState } from 'react';
import { KeyRound, ShieldAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PluginSummary } from '@atd/agent-contracts';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@atd/ui/components/alert';
import { Button } from '@atd/ui/components/button';
import { askConsent } from './plugin-consent-store';
import { PluginReviewChangeList } from './plugin-review-changes';
import { usePluginConsentMutations, usePluginPermissions } from './use-plugin-consents';

/**
 * Re-reviews the user chose to leave for later in this window ("Keep previous permissions"), by
 * plugin and permissions hash: the plugin keeps running with what was approved, its badge still
 * says it asks for more, and a newer revision asks again.
 */
const keptReviews = new Set<string>();

/**
 * What an installed plugin's page asks of the user about permissions (plan T0.10, T1.4): an update
 * that asks for more than was approved, with what changed and Keep previous permissions / Accept
 * changes; and the plugin calls waiting for an answer, which Review opens in the consent dialog.
 */
export function PluginConsentAlerts({
  plugin,
  name,
  connected,
}: {
  plugin: PluginSummary;
  name: string;
  connected: boolean;
}) {
  const { t } = useTranslation('plugins');
  const { t: tSettings } = useTranslation('settings');
  const { overview } = usePluginPermissions(plugin.id, connected);
  const mutations = usePluginConsentMutations();
  const [keptNow, setKeptNow] = useState<string | null>(null);
  const [accepting, setAccepting] = useState(false);
  const review = plugin.review?.state === 'needs-review' ? plugin.review : null;
  const reviewKey = review ? `${plugin.id}\n${review.permissionsHash}` : null;
  const showReview = reviewKey !== null && reviewKey !== keptNow && !keptReviews.has(reviewKey);
  const pending = overview?.pending ?? [];
  const first = pending[0];

  function keep() {
    if (!reviewKey) return;
    keptReviews.add(reviewKey);
    setKeptNow(reviewKey);
  }
  async function accept() {
    if (!review || !plugin.revision) return;
    setAccepting(true);
    try {
      const reviewed = { revision: plugin.revision, permissionsHash: review.permissionsHash };
      await mutations.acceptReview({ id: plugin.id, ...reviewed });
    } catch {
      // The write's toast reports it; the review stays open.
    } finally {
      setAccepting(false);
    }
  }

  return (
    <>
      {showReview ? (
        <div className="flex flex-col gap-3">
          <Alert>
            <ShieldAlert />
            <AlertTitle>
              {tSettings('extensions.plugins.page.needsReviewTitle', { name })}
            </AlertTitle>
            <AlertDescription>{tSettings('extensions.plugins.page.needsReview')}</AlertDescription>
          </Alert>
          <PluginReviewChangeList changes={overview?.changes ?? []} />
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" disabled={accepting} onClick={keep}>
              {t('consent.review.keep')}
            </Button>
            <Button
              type="button"
              disabled={!connected || accepting || !plugin.revision}
              aria-busy={accepting || undefined}
              onClick={() => void accept()}
            >
              {t('consent.review.accept')}
            </Button>
          </div>
        </div>
      ) : null}
      {first ? (
        <Alert>
          <KeyRound />
          <AlertTitle>{t('consent.pending.title', { name })}</AlertTitle>
          <AlertDescription>
            {t('consent.pending.description', { count: pending.length })}
          </AlertDescription>
          <AlertAction>
            <Button
              type="button"
              size="sm"
              disabled={!connected}
              onClick={() => askConsent({ kind: 'pending', request: first })}
            >
              {t('consent.pending.review')}
            </Button>
          </AlertAction>
        </Alert>
      ) : null}
    </>
  );
}
