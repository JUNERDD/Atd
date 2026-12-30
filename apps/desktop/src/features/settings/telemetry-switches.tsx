import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { TELEMETRY_KINDS, type TelemetryKind } from '@atd/agent-contracts';
import type { SettingsBridge, SettingsSnapshot } from '../../client/settings-contract';
import { TELEMETRY_PREFERENCES } from '../../client/telemetry';
import { useSettingsSectionExit } from './settings-navigation';
import { SettingsSwitchRow } from './settings-switch-row';

const SAVERS = {
  usage: 'setTelemetryUsageEnabled',
  performance: 'setTelemetryPerformanceEnabled',
  advanced: 'setTelemetryAdvancedEnabled',
  crash: 'setTelemetryCrashEnabled',
} as const satisfies {
  [K in TelemetryKind]: `setTelemetry${Capitalize<K>}Enabled` & keyof SettingsBridge;
};

interface SwitchProps {
  snapshot: SettingsSnapshot | null;
  surface: 'settings' | 'onboarding';
  vetoed: boolean;
}

function ConsentSwitch({ kind, snapshot, surface, vetoed }: SwitchProps & { kind: TelemetryKind }) {
  const { t } = useTranslation('settings');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  useSettingsSectionExit(() => setError(false));
  const id = `${surface}-telemetry-${kind}`;
  const save = window.desktop?.settings[SAVERS[kind]];
  const enabled = snapshot?.[TELEMETRY_PREFERENCES[kind]] === true;
  async function toggle(next: boolean) {
    if (!save || pending || !snapshot || (next && vetoed)) return;
    setPending(true);
    setError(false);
    try {
      await save(next);
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }
  return (
    <SettingsSwitchRow
      id={id}
      anchor={id}
      title={t(`telemetry.${kind}.title`)}
      description={t(`telemetry.${kind}.description`)}
      checked={enabled}
      disabled={!snapshot || !save || (vetoed && !enabled)}
      pending={pending}
      note={error ? t('telemetry.saveFailed') : undefined}
      onCheckedChange={(next) => void toggle(next)}
    />
  );
}

/** Each category saves independently, with the same scope and wording at both consent points. */
export function TelemetrySwitches(props: SwitchProps) {
  return TELEMETRY_KINDS.map((kind) => <ConsentSwitch key={kind} kind={kind} {...props} />);
}
