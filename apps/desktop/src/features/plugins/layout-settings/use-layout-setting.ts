import { useRef, useState } from 'react';
import { DEFAULT_LAYOUT_SETTING, type LayoutSetting } from '@atd/agent-contracts';
import type { SettingsSnapshot } from '../../../client/settings-contract';
import { useSettingsSectionExit } from '../../settings/settings-navigation';
import { showSettingsSnapshot } from '../../settings/use-settings';

/**
 * The `layout` setting as Interface layout edits it. Each change shows at once and saves the whole
 * setting (the PATCH replaces it); saves run one at a time, in order, and only the newest one's
 * answer ends the draft, so quick toggles and moves never apply out of order. A failed save goes
 * back to the stored setting, which the windows still follow, and its error stays until the next
 * change or leaving the section.
 */
export function useLayoutSetting(snapshot: SettingsSnapshot | null) {
  const write = window.desktop?.settings.setLayout;
  const [draft, setDraft] = useState<LayoutSetting | null>(null);
  const [failed, setFailed] = useState(false);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const latest = useRef(0);
  useSettingsSectionExit(() => setFailed(false));

  function save(next: LayoutSetting) {
    if (!write || !snapshot) return;
    const seq = ++latest.current;
    setFailed(false);
    setDraft(next);
    queue.current = queue.current.then(async () => {
      try {
        const saved = await write(next);
        if (seq === latest.current) {
          showSettingsSnapshot(saved);
          setDraft(null);
        }
      } catch {
        // A later change already moved on; only the newest save reports and ends the draft.
        if (seq === latest.current) {
          setFailed(true);
          setDraft(null);
        }
      }
    });
  }

  return {
    value: draft ?? snapshot?.layout ?? DEFAULT_LAYOUT_SETTING,
    unavailable: !snapshot || !write,
    pending: draft !== null,
    failed,
    save,
  };
}

export type LayoutSettingState = ReturnType<typeof useLayoutSetting>;
