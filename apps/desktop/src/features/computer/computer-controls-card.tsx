import { useState } from 'react';
import { CircleStop } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import { Card } from '@atd/ui/components/card';
import { ItemGroup } from '@atd/ui/components/item';
import { Spinner } from '@atd/ui/components/spinner';
import type { ComputerShellState } from '../../client/computer-contract';
import type { SettingsSnapshot } from '../../client/settings-contract';
import { showErrorToast, showToast } from '../../components/toast-store';
import { SettingsSwitchRow } from '../settings/settings-switch-row';
import { ComputerTypingControls } from './computer-typing-controls';
import { ComputerVisionRow } from './computer-vision-row';
import { computerBridge, refreshComputer } from './use-computer';

export function ComputerControlsCard({
  shell,
  snapshot,
}: {
  shell: ComputerShellState | null;
  snapshot: SettingsSnapshot | null;
}) {
  const { t } = useTranslation('settings');
  const bridge = computerBridge();
  const [pointerPending, setPointerPending] = useState(false);
  function setPointer(visible: boolean) {
    if (!bridge) return;
    setPointerPending(true);
    void bridge
      .setPointerVisible(visible)
      .catch(showErrorToast)
      .finally(() => setPointerPending(false));
  }
  return (
    <Card size="sm" className="settings-card">
      <ItemGroup>
        <SettingsSwitchRow
          id="settings-computer-pointer"
          anchor="computer-pointer"
          title={t('computer.pointer.title')}
          checked={shell?.pointerVisible ?? true}
          pending={pointerPending}
          disabled={!bridge || !shell}
          onCheckedChange={setPointer}
        />
        <ComputerTypingControls shell={shell} />
        <ComputerVisionRow snapshot={snapshot} />
      </ItemGroup>
    </Card>
  );
}

/** Stay available even between status refreshes, when a run may have just started. */
export function StopComputerUse({ offline }: { offline: boolean }) {
  const { t } = useTranslation('settings');
  const bridge = computerBridge();
  const [stopping, setStopping] = useState(false);
  async function stopAll() {
    if (!bridge || stopping) return;
    setStopping(true);
    try {
      const { stoppedRunIds } = await bridge.stopAll();
      refreshComputer();
      showToast({
        kind: 'info',
        text: stoppedRunIds.length
          ? t('computer.stopAll.stopped', { count: stoppedRunIds.length })
          : t('computer.stopAll.nothing'),
      });
    } catch (reason) {
      showErrorToast(reason);
    }
    setStopping(false);
  }
  return (
    <Button
      data-settings-anchor="computer-stop-all"
      title={t('computer.stopAll.description')}
      aria-description={t('computer.stopAll.description')}
      type="button"
      variant="glass"
      disabled={!bridge || offline}
      aria-busy={stopping || undefined}
      aria-disabled={stopping || undefined}
      onClick={() => void stopAll()}
    >
      {stopping ? (
        <Spinner data-icon="inline-start" />
      ) : (
        <CircleStop className="text-destructive" data-icon="inline-start" />
      )}
      {t('computer.stopAll.action')}
    </Button>
  );
}
