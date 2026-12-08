import { Check, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@atd/ui/components/badge';
import { Button } from '@atd/ui/components/button';
import { showErrorToast } from '../../../components/toast-store';
import { MarketplaceBrand } from '../../service/marketplace-brand';
import { openPluginInstallReview } from '../../service/plugin-connect-auth-watch';
import { requestPluginConnect } from '../../service/plugin-connect-bus';
import { pickMarketplaceText, useMarketplaceCatalog } from '../../service/use-marketplace-catalog';
import { useServiceStatus } from '../../service/use-service';
import { isValidPluginSlug } from './rehype-plugin-card';

async function openPluginInSettings(pluginId: string): Promise<void> {
  try {
    await window.desktop?.settings.openItem({ section: 'extensions', plugin: pluginId });
  } catch (error) {
    showErrorToast(error);
  }
}

/**
 * Safe inline recommendation card for `<plugin-card id="<slug>" />` in assistant markdown.
 * Renders only verified entries present in the official marketplace catalog; unknown or malformed
 * slugs render nothing so unverified install buttons can never appear in a transcript.
 *
 * Uses phrasing-safe elements (`span`, `button`) so inline placement inside a paragraph remains
 * valid DOM alongside standalone block placement.
 */
export function PluginCardInline({ id }: { id?: string | undefined }) {
  const { t, i18n } = useTranslation('tasks');
  const { plugins } = useMarketplaceCatalog();
  const connected = useServiceStatus().status?.state === 'connected';

  if (!isValidPluginSlug(id)) return null;
  const entry = plugins.find((plugin) => plugin.id === id);
  if (!entry) return null;

  const language = i18n.resolvedLanguage ?? i18n.language;
  const title = pickMarketplaceText(entry.title, language);
  const tagline = pickMarketplaceText(entry.tagline, language);

  function handleAdd() {
    if (!connected || !entry) return;
    if (entry.layer > 1) {
      openPluginInstallReview(entry.id);
      return;
    }
    requestPluginConnect({ pluginId: entry.id, mode: 'add' });
  }

  return (
    <span
      data-slot="plugin-card-inline"
      data-plugin-id={entry.id}
      data-state={entry.installed ? 'added' : 'recommend'}
      className="my-2 flex w-full flex-wrap items-center gap-2.5 rounded-2xl border border-border bg-card px-3 py-2.5 text-left text-sm text-card-foreground shadow-xs"
    >
      <MarketplaceBrand icon={entry.icon} category={entry.category} name={title} size="md" />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium text-foreground" title={title}>
          {title}
        </span>
        <span className="block truncate text-xs text-muted-foreground" title={tagline}>
          {tagline}
        </span>
      </span>
      {entry.installed ? (
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          <Badge variant="status" tone="green">
            <Check aria-hidden />
            {t('pluginCard.added')}
          </Badge>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={t('pluginCard.viewFor', { name: title })}
            onClick={() => void openPluginInSettings(entry.id)}
          >
            {t('pluginCard.view')}
          </Button>
        </span>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="ml-auto shrink-0"
          disabled={!connected}
          aria-label={t('pluginCard.addFor', { name: title })}
          onClick={handleAdd}
        >
          <Plus data-icon="inline-start" />
          {t('pluginCard.add')}
        </Button>
      )}
    </span>
  );
}
