import { showErrorToast } from '../../components/toast-store';
import { computerBridge } from './use-computer';

/**
 * The extension flavor this build talks to: a Debug build's renderer comes from the dev server and
 * its host manifest allows only the dev flavor, a Release build's only the release flavor. Product
 * names, not translated; `folder` is where the checkout's extension build writes that flavor, which
 * a developer loads when the shell keeps no extension folder (`extensionFolder` `unbundled`).
 */
export const CHROME_EXTENSION = import.meta.env.DEV
  ? { name: 'Atd for Chrome (Dev)', folder: 'dist/dev' }
  : { name: 'Atd for Chrome', folder: 'dist/release' };

/**
 * Shows the extension folder the shell keeps for Chrome's Load unpacked selected in Finder, on the
 * person's click; a failure (the folder is no longer installed, or Finder refused) goes to the
 * error toast, and whatever asked for it stays where it is.
 */
export async function showChromeFolder(): Promise<void> {
  try {
    await computerBridge()?.revealChromeFolder();
  } catch (reason) {
    showErrorToast(reason);
  }
}

/**
 * Opens the extensions page (`chrome://extensions`) on the person's click on the setup steps' link,
 * in their default browser when it is built on Chromium and otherwise in Chrome; a failure (no
 * Chromium browser installed, or it refused) goes to the error toast.
 */
export async function openChromeExtensions(): Promise<void> {
  try {
    await computerBridge()?.openChromeExtensions();
  } catch (reason) {
    showErrorToast(reason);
  }
}
