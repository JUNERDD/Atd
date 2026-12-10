import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PluginPermissionsOverview, PluginSummary } from '@atd/agent-contracts';
import { askConsent } from './plugin-consent-store';
import { PluginNoticeBar } from './plugin-metadata-disclosure';
import { PluginReviewDialog } from './plugin-review-dialog';
import {
  summarizeReviewScope,
  type PluginReviewStatus,
  type ReviewComponentKind,
} from './plugin-review-model';
import type { PluginPageFocus } from './use-extension-route';
import { usePluginPermissions } from './use-plugin-consents';

function useReviewNoticeMessage() {
  const { t, i18n } = useTranslation('plugins');
  const { t: tSettings } = useTranslation('settings');
  const kindLabel = (kind: ReviewComponentKind) =>
    kind === 'preset' ? t('presets.tab') : tSettings(`extensions.plugins.kinds.${kind}`);

  return (
    plugin: PluginSummary,
    review: PluginReviewStatus,
    name: string,
    overview: PluginPermissionsOverview | null,
  ): string => {
    const summary = summarizeReviewScope(review, overview?.changes);
    if (summary.hasSensitive) {
      return t('consent.review.noticeSensitive', { count: summary.expansionCount });
    }
    if (summary.hasCapabilityExpansion) {
      return t('consent.review.noticeCapabilities', { count: summary.expansionCount });
    }
    if (summary.addedKinds.length === 1) {
      const kind = summary.addedKinds[0]!;
      const label = kindLabel(kind);
      const count = plugin.counts[kind];
      if (count > 0) return t('consent.review.noticeKindCount', { kind: label, count });
      return t('consent.review.noticeKinds', { kinds: label });
    }
    if (summary.addedKinds.length > 1) {
      const kinds = new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(
        summary.addedKinds.map(kindLabel),
      );
      return t('consent.review.noticeKinds', { kinds });
    }
    return t('consent.review.noticeFallback', { name });
  };
}

/**
 * Calm single-line permission notices for an installed plugin's page:
 * - Scope expansion (`needs-review`): quiet amber strip summarizing what changed, with "Review
 *   changes" opening the focused `PluginReviewDialog` sheet (auto-opened once when navigating
 *   directly from the list's Review quick action via `focus="review"`).
 * - Waiting runtime consent calls: quiet amber strip whose "Review" opens `PluginConsentDialog`.
 */
export function PluginConsentAlerts({
  plugin,
  name,
  connected,
  focus,
}: {
  plugin: PluginSummary;
  name: string;
  connected: boolean;
  focus?: PluginPageFocus | undefined;
}) {
  const { t } = useTranslation('plugins');
  const permissions = usePluginPermissions(plugin.id, connected);
  const { overview } = permissions;
  const noticeMessage = useReviewNoticeMessage();
  const review = plugin.review?.state === 'needs-review' ? plugin.review : null;
  const reviewKey = review ? `${plugin.id}\n${review.permissionsHash}` : null;
  const [reviewOpen, setReviewOpen] = useState(() => focus === 'review' && reviewKey !== null);
  const [autoOpenedKey, setAutoOpenedKey] = useState<string | null>(() =>
    focus === 'review' && reviewKey !== null ? reviewKey : null,
  );
  if (focus === 'review' && reviewKey !== null && autoOpenedKey !== reviewKey) {
    setAutoOpenedKey(reviewKey);
    setReviewOpen(true);
  }

  const pending = overview?.pending ?? [];
  const first = pending[0];

  return (
    <>
      {review ? (
        <>
          <PluginNoticeBar
            tone="amber"
            message={
              <span className="flex min-w-0 items-center gap-2">
                <span className="extension-status-dot" data-tone="amber" aria-hidden />
                <span className="min-w-0">{noticeMessage(plugin, review, name, overview)}</span>
              </span>
            }
            actionLabel={t('consent.review.action')}
            disabled={false}
            onAction={() => setReviewOpen(true)}
          />
          <PluginReviewDialog
            open={reviewOpen}
            plugin={plugin}
            review={review}
            name={name}
            connected={connected}
            overview={overview}
            failed={permissions.failed}
            onRetry={permissions.retry}
            onClose={() => setReviewOpen(false)}
          />
        </>
      ) : null}
      {first ? (
        <PluginNoticeBar
          tone="amber"
          message={
            <span className="flex min-w-0 items-center gap-2">
              <span className="extension-status-dot" data-tone="amber" aria-hidden />
              <span className="min-w-0">
                {t('consent.pending.notice', { name, count: pending.length })}
              </span>
            </span>
          }
          actionLabel={t('consent.pending.reviewAction')}
          disabled={!connected}
          onAction={() => askConsent({ kind: 'pending', request: first })}
        />
      ) : null}
    </>
  );
}
