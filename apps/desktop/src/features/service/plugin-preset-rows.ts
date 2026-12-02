import type { PluginDetail, PluginPreset } from '@atd/agent-contracts';

/** One preset with what its plugin says about it (the item's title and description). */
export interface PluginPresetRow {
  preset: PluginPreset;
  title: string;
  description: string;
}

/** A plugin's presets as its page lists them, named by their items. */
export function presetRows(detail: PluginDetail): PluginPresetRow[] {
  return (detail.presets ?? []).map((preset) => {
    const item = detail.items.find(
      (entry) => entry.kind === 'preset' && entry.name === preset.name,
    );
    return {
      preset,
      title: item?.title ?? item?.localName ?? preset.name,
      description: item?.description ?? '',
    };
  });
}
