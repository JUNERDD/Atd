import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { PluginDetail, PluginSurfaceSummary } from '@atd/agent-contracts';
import { PluginSurfaceFrame } from './plugin-surface-frame';

/**
 * A plugin page drawn by the plugin itself in its Settings tab (T8-C "<Plugin> page"): a heading
 * and a note saying the plugin draws it in a sandboxed frame and saves through the plugin, then
 * the `settings` surface with a hairline. It cannot message the agent; it saves through its own
 * runtime's `api` functions.
 */
export function PluginSettingsSurface({
  detail,
  surface,
}: {
  detail: PluginDetail;
  surface: PluginSurfaceSummary;
}) {
  const { t } = useTranslation('plugins');
  const ids = useId();
  const { plugin } = detail;
  const name = plugin.displayName || plugin.name;
  return (
    <section className="flex flex-col gap-2 pt-4" aria-labelledby={`${ids}-title`}>
      <div className="flex flex-col gap-0.5">
        <h3 id={`${ids}-title`} className="text-xs font-medium text-foreground">
          {t('surface.settingsSection.title', { plugin: name })}
        </h3>
        <p className="text-xs text-muted-foreground">
          {t('surface.settingsSection.description', { plugin: name })}
        </p>
      </div>
      <PluginSurfaceFrame
        pluginId={plugin.id}
        surface={surface.name}
        placement={{ type: 'settings' }}
        title={surface.title ?? t('surface.settingsSection.title', { plugin: name })}
        bordered
      />
    </section>
  );
}
