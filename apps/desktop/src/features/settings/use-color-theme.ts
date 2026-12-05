import { useState } from 'react';
import { DEFAULT_THEME_SETTING, type ThemeSetting } from '@atd/agent-contracts';
import type { SettingsSnapshot } from '../../client/settings-contract';
import { useSettingsSectionExit } from './settings-navigation';
import { showSettingsSnapshot } from './use-settings';

/**
 * The color theme setting as General › Color theme edits it. A choice shows at once and saves; a
 * further choice waits until that save settles. A failed save goes back to the stored theme, which
 * the open windows still show, and its error stays until the next choice or leaving the section.
 */
export function useColorTheme(snapshot: SettingsSnapshot | null) {
  const save = window.desktop?.settings.setTheme;
  const [draft, setDraft] = useState<ThemeSetting | null>(null);
  const [failed, setFailed] = useState(false);
  useSettingsSectionExit(() => setFailed(false));

  async function choose(source: string) {
    if (!save || !snapshot || draft) return;
    const next = { source };
    setFailed(false);
    setDraft(next);
    try {
      showSettingsSnapshot(await save(next));
    } catch {
      setFailed(true);
    }
    setDraft(null);
  }

  return {
    value: draft ?? snapshot?.theme ?? DEFAULT_THEME_SETTING,
    unavailable: !snapshot || !save,
    pending: draft !== null,
    failed,
    choose,
  };
}

export type ColorThemeSettings = ReturnType<typeof useColorTheme>;
