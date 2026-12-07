import { useState } from 'react';
import { RefreshCw, Shield } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import { Item } from '@atd/ui/components/item';
import { StatusRow } from '../computer/status-row';
import {
  WINDOWS_SETTINGS_SECTIONS,
  windowsStatus,
  type WindowsReadiness,
} from './windows-readiness';

export function WindowsReadinessRefresh({ readiness }: { readiness: WindowsReadiness }) {
  const { t } = useTranslation('common');
  const { refresh, checking, failed } = readiness;
  if (!refresh) return null;
  return (
    <Item asChild size="sm" className="settings-card-row">
      <li className="justify-end">
        {failed && <span role="alert">{t('windowsReadiness.reportError')}</span>}
        <Button type="button" variant="outline" size="sm" disabled={checking} onClick={refresh}>
          <RefreshCw data-icon="inline-start" />
          {t('windowsReadiness.refresh')}
        </Button>
      </li>
    </Item>
  );
}

export function WindowsUipiRow({ readiness }: { readiness: WindowsReadiness }) {
  const { t } = useTranslation('common');
  const check = readiness.check('uipi');
  return (
    <StatusRow
      stackAction
      icon={<Shield aria-hidden="true" />}
      title={t('windowsReadiness.uipi.title')}
      description={t('windowsReadiness.uipi.description')}
      note={
        check && check.status !== 'pass'
          ? t(`windowsReadiness.${windowsStatus(check, false)}`)
          : undefined
      }
    />
  );
}

export function WindowsSettingsAction({
  name,
  title,
  beforeOpen,
}: {
  name: keyof typeof WINDOWS_SETTINGS_SECTIONS;
  title: string;
  beforeOpen?: (() => Promise<void>) | undefined;
}) {
  const { t } = useTranslation('common');
  const open = window.desktop?.settings?.openSection;
  const [state, setState] = useState<'idle' | 'pending' | 'failed'>('idle');
  if (!open) return null;
  async function openSettings() {
    if (!open || state === 'pending') return;
    setState('pending');
    try {
      await beforeOpen?.();
      await open(WINDOWS_SETTINGS_SECTIONS[name]);
      setState('idle');
    } catch {
      setState('failed');
    }
  }
  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label={t('windowsReadiness.openSettingsFor', { check: title })}
        disabled={state === 'pending'}
        onClick={() => void openSettings()}
      >
        {t('windowsReadiness.openSettings')}
      </Button>
      {state === 'failed' && (
        <span className="settings-inline-error" role="alert">
          {t('windowsReadiness.openError')}
        </span>
      )}
    </div>
  );
}
