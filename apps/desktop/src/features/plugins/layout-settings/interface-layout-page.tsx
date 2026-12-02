import { useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { CircleAlert } from 'lucide-react';
import { DEFAULT_LAYOUT_SETTING, restorePluginDefaults } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import { Card } from '@atd/ui/components/card';
import { ItemGroup } from '@atd/ui/components/item';
import type { SettingsSnapshot } from '../../../client/settings-contract';
import { SettingsHeading } from '../../settings/settings-heading';
import { useSettingsNavigation } from '../../settings/settings-navigation';
import { useContributions } from '../use-contributions';
import { layoutCounts, layoutPageSlots } from './layout-edits';
import { LayoutHomeGroup } from './layout-home-group';
import { LayoutLinkRow } from './layout-link-row';
import { LayoutSlotGroup } from './layout-slot-group';
import { useLayoutSetting } from './use-layout-setting';

/**
 * General › Interface layout, a sub-page of General's history (T8-B): one card per slot it lists
 * (quick commands, turn actions, the panel header, a session's menu) with every entry, hidden ones
 * included, then what fills the home screen (`LayoutHomeGroup`), then the launch row, whose order
 * and switches Commands owns, as a link there, and "Restore plugin defaults", which puts plugin
 * entries back where their plugins place them while built-ins the user hid stay hidden. Every
 * change saves at once.
 */
export function InterfaceLayoutPage({ snapshot }: { snapshot: SettingsSnapshot | null }) {
  const { t } = useTranslation('settings');
  const layout = useLayoutSetting(snapshot);
  const { slots, loaded } = useContributions();
  const navigate = useSettingsNavigation();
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
        {!loaded && <p className="settings-field-note">{t('interfaceLayout.loading')}</p>}
        {layoutPageSlots(slots).map((contributions) => (
          <LayoutSlotGroup key={contributions.slot} contributions={contributions} layout={layout} />
        ))}
        <LayoutHomeGroup snapshot={snapshot} />
        <section className="settings-shortcut-group" aria-labelledby="settings-layout-launch-row">
          <h3 id="settings-layout-launch-row" className="settings-section-title">
            {t('interfaceLayout.launchRow.group')}
          </h3>
          <Card size="sm" className="settings-card">
            <ItemGroup>
              <LayoutLinkRow
                title={t('interfaceLayout.launchRow.title')}
                description={t('interfaceLayout.launchRow.description')}
                onOpen={() => navigate('commands')}
              />
            </ItemGroup>
          </Card>
        </section>
        <section className="settings-shortcut-group items-start">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="aria-disabled:opacity-50"
            disabled={layout.unavailable}
            // Stays focusable once nothing is left to restore, so focus does not drop away.
            aria-disabled={!restorable || undefined}
            aria-describedby="settings-layout-restore-note"
            onClick={() => {
              if (restorable) layout.save(restored);
            }}
          >
            {t('interfaceLayout.restore')}
          </Button>
          <p id="settings-layout-restore-note" className="settings-field-note">
            {t('interfaceLayout.restoreNote')}
          </p>
          {layout.failed && (
            <p className="settings-inline-error" role="alert">
              <CircleAlert aria-hidden="true" />
              <span>{t('interfaceLayout.saveFailed')}</span>
            </p>
          )}
        </section>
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
