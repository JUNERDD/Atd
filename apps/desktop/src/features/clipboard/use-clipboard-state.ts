import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { ClipboardControls, ClipboardSettingsBridge } from '../../client/contract';
import type { CallParams, CallResult } from '../../native-bridge/client';

export function useClipboardState(bridge: ClipboardSettingsBridge | undefined) {
  const [state, setState] = useState<CallResult<'clips.preferences'>>();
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
export function useClipboardPrivacy(bridge: ClipboardControls, refresh: () => Promise<void>) {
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
  const [pending, setPending] = useState<Change & { confirmRemoval: number }>();
  function configure(change: Change) {
    void save(async () => {
      const { pendingRemoval } = await bridge.configure(change);
      setPending(pendingRemoval ? { ...change, confirmRemoval: pendingRemoval } : undefined);
    });
  }
  async function excludeApps() {
    const apps = await window.desktop!.settings.pickApps();
    if (apps.length) await bridge.configure({ addExcluded: apps });
  }
  return {
    busy,
    failed,
    configure,
    pending,
    cancel: () => setPending(undefined),
    save,
    clear: () => void save(() => bridge.clear()),
    exclude: () => void save(excludeApps),
    grant: () => void save(() => window.desktop!.settings.requestAccessibility()),
  };
}
