import { useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { CircleAlert } from 'lucide-react';
import { DEFAULT_LAYOUT_SETTING, restorePluginDefaults } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import type { SettingsSnapshot } from '../../../client/settings-contract';
import { SettingsHeading } from '../../settings/settings-heading';
import { useContributions } from '../use-contributions';
import { layoutCounts, layoutPageSlots } from './layout-edits';
import { LayoutHomeGroup } from './layout-home-group';
import { LayoutLinkRow } from './layout-link-row';
import { LayoutSlotGroup } from './layout-slot-group';
import { LayoutSlotsPlaceholder } from './layout-slots-placeholder';
import { useLayoutSetting } from './use-layout-setting';

/**
 * General › Interface layout, a sub-page of General's history (T8-B): one card per slot it lists
 * (quick commands, turn actions, the panel header, a session's menu) with every entry, hidden ones
 * included, then what fills the home screen while plugins offer a choice (`LayoutHomeGroup`), then
 * "Restore plugin defaults" at the end, as the other settings pages place their restore: it puts
 * plugin entries back where their plugins place them while built-ins the user hid stay hidden.
 * Every change saves at once; a failed save says so beside Restore.
 */
export function InterfaceLayoutPage({ snapshot }: { snapshot: SettingsSnapshot | null }) {
  const { t } = useTranslation('settings');
  const layout = useLayoutSetting(snapshot);
  const { slots, loaded } = useContributions();
  const groups = useRef<HTMLDivElement>(null);
  // The page flows in the window's scroller, so it opens at its top like a section does.
  useLayoutEffect(() => {
    const viewport = groups.current?.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
    if (viewport) viewport.scrollTop = 0;
  }, []);
  const restored = restorePluginDefaults(layout.value);
  const restorable = JSON.stringify(restored) !== JSON.stringify(layout.value);
  return (
    <>
      <SettingsHeading
        subpage
        title={t('interfaceLayout.title')}
        description={t('interfaceLayout.description')}
        backLabel={t('interfaceLayout.back')}
      />
      <div ref={groups} className="settings-shortcut-groups">
        {!loaded ? (
          <LayoutSlotsPlaceholder label={t('interfaceLayout.loading')} />
        ) : (
          layoutPageSlots(slots).map((contributions) => (
            <LayoutSlotGroup
              key={contributions.slot}
              contributions={contributions}
              layout={layout}
            />
          ))
        )}
        <LayoutHomeGroup snapshot={snapshot} />
        <div className="settings-shortcut-restore">
          {layout.failed && (
            <p id="settings-layout-save-error" className="settings-inline-error" role="alert">
              <CircleAlert aria-hidden="true" />
              <span>{t('interfaceLayout.saveFailed')}</span>
            </p>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="aria-disabled:opacity-50"
            disabled={layout.unavailable}
            // Stays focusable once nothing is left to restore, so focus does not drop away.
            aria-disabled={!restorable || undefined}
            aria-describedby={layout.failed ? 'settings-layout-save-error' : undefined}
            onClick={() => {
              if (restorable) layout.save(restored);
            }}
          >
            {t('interfaceLayout.restore')}
          </Button>
        </div>
      </div>
    </>
  );
}

/**
 * General › Appearance: Interface layout as one row that opens its sub-page, saying how many
 * entries are hidden and how many come from plugins.
 */
export function InterfaceLayoutRow({
  snapshot,
  onOpen,
}: {
  snapshot: SettingsSnapshot | null;
  onOpen: () => void;
}) {
  const { t } = useTranslation('settings');
  const { slots, loaded } = useContributions();
  const counts = layoutCounts(slots, snapshot?.layout ?? DEFAULT_LAYOUT_SETTING);
  const parts = [
    counts.hidden > 0 ? t('interfaceLayout.summary.hidden', { count: counts.hidden }) : null,
    counts.plugins > 0 ? t('interfaceLayout.summary.plugins', { count: counts.plugins }) : null,
  ].filter((part) => part !== null);
  let summary = t('interfaceLayout.summary.default');
  if (!loaded) summary = t('interfaceLayout.summary.loading');
  else if (parts.length > 0) summary = parts.join(' · ');
  return (
    <LayoutLinkRow
      anchor="settings-interface-layout"
      title={t('interfaceLayout.title')}
      description={summary}
      onOpen={onOpen}
    />
  );
}
