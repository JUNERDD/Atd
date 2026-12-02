import { useTranslation } from 'react-i18next';
import { cn } from '@atd/ui/lib/utils';
import { showErrorToast } from '../../../components/toast-store';

/** Opens one plugin's page in Settings › Extensions; a refusal reads as a toast. */
async function openPluginPage(pluginId: string): Promise<void> {
  try {
    await window.desktop?.settings.openItem({ section: 'extensions', plugin: pluginId });
  } catch (error) {
    showErrorToast(error);
  }
}

/**
 * A plugin's name where the transcript says what it did: the name as the run froze it (user data,
 * never translated), a link to the plugin's page. It keeps at most half its line, so the sentence
 * beside it always has room; the tooltip names the plugin in full and where the link goes.
 */
export function PluginLink({
  pluginId,
  name,
  className,
}: {
  pluginId: string;
  name: string;
  className?: string;
}) {
  const { t } = useTranslation('tasks');
  return (
    <button
      type="button"
      className={cn(
        'max-w-1/2 truncate rounded-sm font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:underline focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset',
        className,
      )}
      title={t('pluginEffect.openPlugin', { name })}
      onClick={() => void openPluginPage(pluginId)}
    >
      {name}
    </button>
  );
}
