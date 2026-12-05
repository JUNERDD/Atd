import { useEffect, useRef } from 'react';
import { useMutation } from '@tanstack/react-query';
import type {
  PluginConfigRequest,
  PluginDetail,
  PluginSettingsRequest,
} from '@atd/agent-contracts';
import { messageOf } from '../../lib/errors';
import { PluginSettingsSurface } from '../plugins/surfaces/plugin-settings-surface';
import { settingsSurfaceOf } from '../plugins/surfaces/settings-surface';
import { queryClient } from '../../lib/query-client';
import { extensionWrite, serviceApi } from './extension-writes';
import { PluginConfigForm } from './plugin-config-form';
import { asPluginDetail } from './plugin-rows';
import { PluginSettingsForm } from './plugin-settings-form';
import type { PluginResult } from './use-plugin-mutations';

// Holds the plugin busy while it runs; the form shows a failure in place, so no toast.
const saveSettings = extensionWrite(
  'plugin',
  async ({ id, values }: { id: string; values: PluginSettingsRequest['values'] }) =>
    asPluginDetail(await serviceApi().setPluginSettings(id, values)),
  { quiet: true },
);

/**
 * A plugin page's Settings tab: the plugin's own settings (`PluginSettingsForm`), then the values
 * a Claude plugin asks for (`PluginConfigForm`), then the page the plugin draws itself
 * (`PluginSettingsSurface`), alone when it has neither. A save's answer replaces the page's
 * detail.
 */
export function PluginSettingsTab({
  detail,
  connected,
  pending,
  focus,
  configure,
  onReplace,
}: {
  detail: PluginDetail;
  connected: boolean;
  /** A write for the plugin is running. */
  pending: boolean;
  /** Scrolls the tab into view when the page opens, as More › Configure asks. */
  focus: boolean;
  configure: (
    id: string,
    values: PluginConfigRequest['values'],
  ) => Promise<PluginResult<PluginDetail>>;
  onReplace: (detail: PluginDetail) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const save = useMutation(saveSettings, queryClient).mutateAsync;
  const { plugin } = detail;
  useEffect(() => {
    if (focus) ref.current?.scrollIntoView({ block: 'start' });
  }, [focus]);
  const replaced = async (write: Promise<PluginResult<PluginDetail>>) => {
    const result = await write;
    if (result.ok) onReplace(result.value);
    return result;
  };
  // A new revision may declare other fields, so the forms start over with it.
  const key = `${plugin.id}\n${plugin.revision ?? ''}`;
  const surface = settingsSurfaceOf(detail);
  return (
    <div ref={ref} className="flex flex-col gap-6">
      {detail.settings ? (
        <PluginSettingsForm
          key={key}
          settings={detail.settings}
          disabled={!connected}
          pending={pending}
          onSave={(values) =>
            replaced(
              save({ id: plugin.id, values }).then(
                (value): PluginResult<PluginDetail> => ({ ok: true, value }),
                (error: unknown) => ({ ok: false, error: messageOf(error) }),
              ),
            )
          }
        />
      ) : null}
      {detail.userConfig.length ? (
        <PluginConfigForm
          key={key}
          detail={detail}
          disabled={!connected}
          pending={pending}
          onSave={(values) => replaced(configure(plugin.id, values))}
        />
      ) : null}
      {surface ? <PluginSettingsSurface key={key} detail={detail} surface={surface} /> : null}
    </div>
  );
}
