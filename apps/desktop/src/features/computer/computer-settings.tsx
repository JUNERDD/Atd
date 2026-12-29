import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { COMPUTER_BROWSER_ADDON, isChromeBinding, type TargetBinding } from '@atd/agent-contracts';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@atd/ui/components/alert-dialog';
import { Card } from '@atd/ui/components/card';
import { ItemGroup } from '@atd/ui/components/item';
import type { SettingsSnapshot } from '../../client/settings-contract';
import { showErrorToast, showToast } from '../../components/toast-store';
import { FieldHint } from '../../components/field-hint';
import { useAddon } from '../addons/use-addons';
import { ExtensionLoadError } from '../service/extension-detail-fields';
import { SettingsActionPage } from '../settings/settings-action-page';
import { SettingsHeading } from '../settings/settings-heading';
import { AddTargetMenu } from './computer-add-target';
import { ComputerApplicationDialog } from './computer-application-dialog';
import { ComputerBrowserDialog } from './computer-browser-dialog';
import { ComputerBrowserCard } from './computer-browser-card';
import { ComputerControlsCard, StopComputerUse } from './computer-controls-card';
import { ComputerStatusCard } from './computer-status-card';
import { ComputerTargetRow } from './computer-target-row';
import type { TargetKind } from './computer-target-words';
import { ComputerUnsettledNotice } from './computer-unsettled-notice';
import {
  busyRun,
  computerBridge,
  refreshComputer,
  useComputerShellState,
  useComputerStatus,
} from './use-computer';

/** One titled group of the page: its title over a card or the group's own state. */
function ComputerGroup({
  id,
  title,
  hint,
  action,
  children,
}: {
  id: string;
  title: string;
  hint?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="settings-shortcut-group" aria-labelledby={id}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <h3 id={id} className="settings-section-title">
            {title}
          </h3>
          {hint && <FieldHint side="bottom" text={hint} />}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

export function ComputerSettings({ snapshot }: { snapshot: SettingsSnapshot | null }) {
  const { t } = useTranslation('settings');
  const { available, connected, status, error, retry } = useComputerStatus({ live: true });
  const shell = useComputerShellState();
  const { addon } = useAddon(COMPUTER_BROWSER_ADDON);
  const [adding, setAdding] = useState<TargetKind | null>(null);
  const [disconnecting, setDisconnecting] = useState<TargetBinding | null>(null);
  // The dialog keeps naming the target while it closes.
  const [shown, setShown] = useState(disconnecting);
  if (disconnecting && disconnecting !== shown) setShown(disconnecting);
  if (!available)
    return <SettingsHeading title={t('computer.title')} description={t('computer.description')} />;
  const bridge = computerBridge();
  const offline = !connected || !status;
  // A site allowed in the person's own Chrome counts under its profile in Atd for Chrome instead.
  const bindings = (status?.bindings ?? []).filter((binding) => !isChromeBinding(binding));

  // The new row confirms an added target, and a removed row a plain disconnect; only what lands
  // out of sight (automations to authorize again) is said in a toast.
  function prepared() {
    setAdding(null);
    refreshComputer();
  }
  function signIn(binding: TargetBinding) {
    void bridge?.openProfile(binding.bindingId).catch(showErrorToast);
  }
  async function disconnect(binding: TargetBinding) {
    if (!bridge) return;
    try {
      const { invalidatedAutomationIds } = await bridge.removeBinding(binding.bindingId);
      refreshComputer();
      const count = invalidatedAutomationIds.length;
      if (count)
        showToast({ kind: 'info', text: t('computer.targets.disconnectedAutomations', { count }) });
    } catch (reason) {
      showErrorToast(reason);
    }
  }

  return (
    <SettingsActionPage
      columnClassName="mx-auto max-w-3xl"
      actions={<StopComputerUse offline={offline} />}
    >
      <SettingsHeading title={t('computer.title')} />
      <div className="flex flex-col gap-6">
        <ComputerUnsettledNotice shell={shell} />
        <ComputerGroup
          id="settings-computer-targets"
          title={t('computer.targets.title')}
          hint={t('computer.targets.access')}
          action={
            <AddTargetMenu
              offline={offline}
              browserInstalled={Boolean(addon?.installed)}
              onAdd={setAdding}
            />
          }
        >
          <div data-settings-anchor="computer-targets">
            {error && !status && connected ? (
              <ExtensionLoadError message={error} onRetry={retry} />
            ) : !bindings.length ? (
              <p className="text-sm text-muted-foreground">
                {!connected
                  ? t('computer.targets.offline')
                  : !status
                    ? t('computer.targets.loading')
                    : t('computer.targets.emptyDescription')}
              </p>
            ) : (
              <Card size="sm" className="settings-card">
                <ItemGroup aria-labelledby="settings-computer-targets">
                  {bindings.map((binding) => (
                    <ComputerTargetRow
                      key={binding.bindingId}
                      binding={binding}
                      busy={Boolean(busyRun(status, binding.bindingId))}
                      disabled={offline}
                      onSignIn={signIn}
                      onDisconnect={setDisconnecting}
                    />
                  ))}
                </ItemGroup>
              </Card>
            )}
          </div>
        </ComputerGroup>
        <ComputerGroup id="settings-computer-status" title={t('computer.groups.status')}>
          <ComputerStatusCard shell={shell} status={status} snapshot={snapshot} />
        </ComputerGroup>
        <ComputerGroup id="settings-computer-engines" title={t('computer.groups.engines')}>
          <ComputerBrowserCard shell={shell} offline={offline} />
        </ComputerGroup>
        <ComputerGroup id="settings-computer-controls" title={t('computer.groups.controls')}>
          <ComputerControlsCard shell={shell} snapshot={snapshot} />
        </ComputerGroup>
      </div>
      <ComputerBrowserDialog
        open={adding === 'browser'}
        onOpenChange={(open) => setAdding(open ? 'browser' : null)}
        onPrepared={prepared}
      />
      <ComputerApplicationDialog
        open={adding === 'application'}
        onOpenChange={(open) => setAdding(open ? 'application' : null)}
        onPrepared={prepared}
      />
      <AlertDialog
        open={Boolean(disconnecting)}
        onOpenChange={(open) => {
          if (!open) setDisconnecting(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('computer.targets.disconnectTitle', { name: shown?.label ?? '' })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t('computer.targets.disconnectDescription')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('computer.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (disconnecting) void disconnect(disconnecting);
              }}
            >
              {t('computer.targets.disconnect')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsActionPage>
  );
}
