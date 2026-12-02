import { useRef, useState } from 'react';
import { DEFAULT_HOME_EMPTY_SETTING, type HomeEmptySetting } from '@atd/agent-contracts';
import type { SettingsSnapshot } from '../../../client/settings-contract';
import { useSettingsSectionExit } from '../../settings/settings-navigation';
import { showSettingsSnapshot } from '../../settings/use-settings';

/**
 * The `homeEmpty` setting as Interface layout's Home group edits it. A choice shows at once and
 * saves; only the newest save's answer ends the draft, so quick changes never apply out of order.
 * A failed save goes back to the stored choice, and its error stays until the next choice or
 * leaving the section.
 */
export function useHomeEmptySetting(snapshot: SettingsSnapshot | null) {
  const write = window.desktop?.settings.setHomeEmpty;
  const [draft, setDraft] = useState<{ value: HomeEmptySetting } | null>(null);
  const [failed, setFailed] = useState(false);
  const latest = useRef(0);
  useSettingsSectionExit(() => setFailed(false));

  function choose(next: HomeEmptySetting) {
    if (!write || !snapshot) return;
    const seq = ++latest.current;
    setFailed(false);
    setDraft({ value: next });
    void write(next).then(
      (saved) => {
        if (seq !== latest.current) return;
        showSettingsSnapshot(saved);
        setDraft(null);
      },
      () => {
        if (seq !== latest.current) return;
        setFailed(true);
        setDraft(null);
      },
    );
  }

  return {
    value: draft ? draft.value : (snapshot?.homeEmpty ?? DEFAULT_HOME_EMPTY_SETTING),
    unavailable: !snapshot || !write,
    pending: draft !== null,
    failed,
    choose,
  };
}
