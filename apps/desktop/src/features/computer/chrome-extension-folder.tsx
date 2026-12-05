import { FolderOpen } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import { showChromeFolder } from './chrome-extension';

/**
 * The absolute path of the extension folder the shell keeps, for the person to find in Chrome's
 * Load unpacked dialog: selectable, and wrapping anywhere so a long path stays whole at every
 * width instead of truncating.
 */
export function ChromeFolderPath({ path }: { path: string }) {
  return (
    <span className="block font-mono text-xs wrap-anywhere whitespace-normal text-foreground select-text">
      {path}
    </span>
  );
}

/** Settings' Show in Finder for the extension folder; only offered while it is installed. */
export function ChromeFolderButton() {
  const { t } = useTranslation('settings');
  return (
    <Button type="button" variant="outline" size="sm" onClick={() => void showChromeFolder()}>
      <FolderOpen data-icon="inline-start" />
      {t('computer.chrome.showFolder')}
    </Button>
  );
}
