import { useEffect, useState } from 'react';
import type { ShellDoctorReport } from '../../client/diagnostics-contract';
import { WINDOWS_SYSTEM_SETTINGS_SECTIONS } from '../../client/settings-contract';
import { onWindowActive } from '../../window-state';

export const WINDOWS_CHECKS = {
  webview2: { id: 'windows.webview2', title: 'onboarding:windowsReadiness.webview2.title' },
  microphone: { id: 'windows.microphone', title: 'onboarding:windowsReadiness.microphone.title' },
  uipi: { id: 'windows.uipi', title: 'common:windowsReadiness.uipi.title' },
  ocrLanguages: {
    id: 'windows.ocr_languages',
    title: 'onboarding:windowsReadiness.ocrLanguages.title',
  },
  startup: { id: 'windows.startup', title: 'onboarding:windowsReadiness.startup.title' },
  uia: { id: 'windows.uia', title: 'settings:computer.windows.uia.title' },
  capture: { id: 'windows.capture', title: 'settings:computer.windows.capture.title' },
} as const;

export type WindowsCheck = keyof typeof WINDOWS_CHECKS;
type ShellCheck = ShellDoctorReport['checks'][number];

export const WINDOWS_SETTINGS_SECTIONS = WINDOWS_SYSTEM_SETTINGS_SECTIONS;

export function useWindowsReadiness() {
  const shellReport = window.desktop?.diagnostics?.shellReport;
  const [generation, setGeneration] = useState(0);
  const [result, setResult] = useState<{
    generation: number;
    report: ShellDoctorReport | null;
  }>();
  const refresh = () => setGeneration((current) => current + 1);
  useEffect(() => {
    if (!shellReport) return;
    return onWindowActive((active) => {
      if (active) setGeneration((current) => current + 1);
    });
  }, [shellReport]);
  useEffect(() => {
    if (!shellReport) return;
    let current = true;
    void Promise.resolve()
      .then(shellReport)
      .then(
        (report) => {
          if (current) setResult({ generation, report });
        },
        () => {
          if (current) setResult({ generation, report: null });
        },
      );
    return () => {
      current = false;
    };
  }, [generation, shellReport]);
  const latest = shellReport && result?.generation === generation ? result : undefined;
  return {
    checking: !!shellReport && !latest,
    failed: latest?.report === null,
    refresh: shellReport ? refresh : undefined,
    check: (name: WindowsCheck): ShellCheck | undefined =>
      latest?.report?.checks.find((check) => check.id === WINDOWS_CHECKS[name].id),
  };
}

export type WindowsReadiness = ReturnType<typeof useWindowsReadiness>;

export function windowsStatus(check: ShellCheck | undefined, checking: boolean) {
  if (checking) return 'checking';
  switch (check?.status) {
    case 'pass':
      return 'ready';
    case 'warn':
      return 'checkRequired';
    case 'fail':
      return 'unavailable';
    case 'skipped':
    case undefined:
      return 'unknown';
  }
}
