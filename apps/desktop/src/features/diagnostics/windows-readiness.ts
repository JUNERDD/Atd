import { useEffect, useState } from 'react';
import type { ShellDoctorReport } from '../../client/diagnostics-contract';
import { onWindowActive } from '../../window-state';

const CHECK_IDS = {
  webview2: 'windows.webview2',
  microphone: 'windows.microphone',
  uipi: 'windows.uipi',
  ocrLanguages: 'windows.ocr_languages',
  startup: 'windows.startup',
  uia: 'windows.uia',
  capture: 'windows.capture',
} as const;

export type WindowsCheck = keyof typeof CHECK_IDS;
type ShellCheck = ShellDoctorReport['checks'][number];

export const WINDOWS_SETTINGS_SECTIONS = {
  microphone: 'system-microphone',
  ocrLanguages: 'system-language',
  startup: 'system-startup',
} as const;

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
  const latest = result?.generation === generation ? result : undefined;
  return {
    checking: !!shellReport && !latest,
    failed: latest?.report === null,
    refresh: shellReport ? refresh : undefined,
    check: (name: WindowsCheck): ShellCheck | undefined =>
      latest?.report?.checks.find((check) => check.id === CHECK_IDS[name]),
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
