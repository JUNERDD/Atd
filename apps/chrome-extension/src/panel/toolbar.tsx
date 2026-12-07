import { useTranslation } from 'react-i18next';
import type { PanelMessage } from '../messages/panel.ts';
import type { LinkStatus } from '../pages/link.ts';
import { usePlatformPolicy } from '../pages/use-platform-policy.ts';
import type { SiteState } from './model.ts';
import { MoreMenu } from './more-menu.tsx';

const STATUS_KEYS = {
  connected: 'header.connected',
  connecting: 'header.connecting',
  notConnected: 'header.notConnected',
} as const satisfies Record<LinkStatus, string>;

/**
 * The panel's toolbar, as a Mac sidebar's: the connection on the leading side and the More menu on
 * the trailing one. Chrome's own side panel header above it already names the extension (and its
 * development flavor) and holds pin and close, so the panel repeats neither.
 *
 * While this copy was loaded from another folder than the one Atd keeps (`PanelView.outdated`),
 * Update leads the trailing side, as the Update button does in Atd's own panel header: it opens
 * Atd's Computer Use settings, whose row for this profile says how to load that folder and shows
 * it; its tooltip says the same in one sentence. Like the More menu's commands it travels to the
 * shell, so it is dimmed while the shell cannot be reached.
 */
export function PanelToolbar({
  status,
  site,
  outdated,
  shellEnabled,
  onChoose,
}: {
  /** Null while the first state is on its way. */
  status: LinkStatus | null;
  site: SiteState | null;
  outdated: boolean;
  shellEnabled: boolean;
  onChoose: (message: PanelMessage, options?: { close: boolean }) => void;
}) {
  const { t } = useTranslation('panel');
  const policy = usePlatformPolicy();
  return (
    <header className="pp-toolbar">
      {status ? (
        <output className="pp-status" data-state={status}>
          <span className="link-dot" aria-hidden="true" />
          {t(STATUS_KEYS[status])}
        </output>
      ) : (
        <span />
      )}
      <div className="pp-toolbar-end">
        {outdated ? (
          <button
            type="button"
            className="btn-filled pp-row-btn"
            title={t('outdated.tooltip', { page: policy.extensionsPage })}
            aria-disabled={!shellEnabled}
            onClick={() => {
              if (shellEnabled) onChoose({ type: 'settings.open' }, { close: true });
            }}
          >
            {t('outdated.update')}
          </button>
        ) : null}
        <MoreMenu site={site} shellEnabled={shellEnabled} onChoose={onChoose} />
      </div>
    </header>
  );
}
