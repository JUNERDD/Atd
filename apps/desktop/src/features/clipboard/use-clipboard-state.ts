import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import type { ClipboardControls } from '../../client/contract';
import { useTranslation } from 'react-i18next';
import type { CallParams, CallResult } from '../../native-bridge/client';

export function useClipboardState<T>(bridge: ClipboardControls<T> | undefined) {
  const [state, setState] = useState<T>();
  const [failed, setFailed] = useState(false);
  const sequence = useRef(0);
  async function refresh() {
    if (!bridge) return;
    const id = ++sequence.current;
    try {
      const data = await bridge.read();
      if (id === sequence.current) {
        setState(data);
        setFailed(false);
      }
    } catch {
      if (id === sequence.current) setFailed(true);
    }
  }
  const changed = useEffectEvent(refresh);
  useEffect(() => bridge?.subscribe(() => void changed()), [bridge]);
  return { state, failed, refresh };
}

export type Capacity = Pick<
  CallResult<'clips.preferences'>,
  'maxItems' | 'itemCount' | 'pinnedCount'
>;

/** The settings page gets only counts. Quick paste already has the complete, unfiltered list. */
export function useHistoryLimit(state: CallResult<'clips.state'> | Capacity | undefined) {
  const { t, i18n } = useTranslation('clipboard');
  const usage =
    state && 'records' in state
      ? {
          maxItems: state.maxItems,
          itemCount: state.records.length,
          pinnedCount: state.records.reduce((total, item) => total + Number(item.pinned), 0),
        }
      : state;
  const description =
    usage &&
    t('itemLimitHint', {
      saved: usage.itemCount.toLocaleString(i18n.language),
      pinned: usage.pinnedCount.toLocaleString(i18n.language),
    });
  return { usage, description };
}

export const retentionDays = ['1', '3', '7', '14', '30', '90', '180', '365', '0'] as const;

export function retentionLabel(t: TFunction<'clipboard'>, days: string) {
  return days === '0' ? t('noExpiry') : t('days', { count: Number(days) });
}

type PreviewPreferences = Pick<
  CallResult<'clips.preferences'>,
  'siteIcons' | 'prefetchIcons' | 'fileSnapshots' | 'recordingCovers'
>;

/** A single choice sets both flags, so changing scope never passes through
 * an intermediate setting with broader consent. */
export function previewOptions(
  state: PreviewPreferences | undefined,
  configure: (change: CallParams<'clips.configure'>) => void,
) {
  return [
    {
      id: 'file-snapshots',
      title: 'fileSnapshots',
      hint: 'fileSnapshotsHint',
      choices: ['off', 'supplied', 'covers'],
      value: !state?.fileSnapshots ? 'off' : state.recordingCovers ? 'covers' : 'supplied',
      change: (mode: string) =>
        configure({
          fileSnapshots: mode === 'supplied' || mode === 'covers',
          recordingCovers: mode === 'covers',
        }),
    },
    {
      id: 'site-icons',
      title: 'siteIcons',
      hint: 'siteIconsHint',
      choices: ['off', 'shown', 'copied'],
      value: !state?.siteIcons ? 'off' : state.prefetchIcons ? 'copied' : 'shown',
      change: (mode: string) =>
        configure({
          siteIcons: mode === 'shown' || mode === 'copied',
          prefetchIcons: mode === 'copied',
        }),
    },
  ] as const;
}

/** Both surfaces send only the changed preference. The shell owns consent
 * and merges each update against the current configuration. */
export function useClipboardPrivacy<T>(bridge: ClipboardControls<T>, refresh: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [failed, error] = useState(false);
  async function save(work: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    error(false);
    try {
      await work();
    } catch {
      error(true);
    } finally {
      await refresh();
      setBusy(false);
    }
  }
  type Change = CallParams<'clips.configure'>;
  function configure(change: Change) {
    void save(() => bridge.configure(change));
  }
  async function excludeApps() {
    const apps = await window.desktop!.settings.pickApps();
    if (apps.length) await bridge.configure({ addExcluded: apps });
  }
  return {
    busy,
    failed,
    configure,
    save,
    clear: () => void save(() => bridge.clear()),
    exclude: () => void save(excludeApps),
    grant: () => void save(() => window.desktop!.settings.requestAccessibility()),
  };
}
