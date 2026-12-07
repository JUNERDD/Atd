import { fireEvent, render, screen, within } from '@testing-library/react';
import { TooltipProvider } from '@atd/ui/components/tooltip';
import { afterEach, expect, it, vi } from 'vitest';
import { installBridge } from '../../../tests/app-test-bridge';
import type { ShellDoctorReport } from '../../client/diagnostics-contract';
import { changeAppLanguage } from '../../i18n';
import { SettingsNavigationContext } from '../settings/settings-navigation';
import { DiagnosticsSettings } from './diagnostics-settings';

type Check = ShellDoctorReport['checks'][number];

function check(id: string, settingsSection?: string): Check {
  return {
    id,
    layer: 'shell_and_toolchain',
    status: 'warn',
    reasonCode: 'not_granted',
    durationMs: 0,
    metrics: [],
    ...(settingsSection
      ? {
          remediation: {
            remediationCode: 'smoke',
            action: 'open_settings_section',
            settingsSection,
          },
        }
      : {}),
  };
}

const checks = [
  check('windows.webview2'),
  check('windows.microphone', 'system-microphone'),
  check('windows.uipi'),
  check('windows.ocr_languages', 'system-language'),
  check('windows.startup', 'system-startup'),
  check('windows.uia'),
  check('windows.capture'),
  check('native.chrome_extension_channel', 'computer'),
  check('windows.unrecognized', 'system-unrecognized'),
];

function install() {
  installBridge();
  vi.stubGlobal('__atdPlatform', 'win32');
  const desktop = window.desktop!;
  window.desktop = {
    ...desktop,
    diagnostics: {
      shellReport: async () => ({
        capturedAt: '2026-12-07T00:00:00.000Z',
        appVersion: '1.0',
        buildNumber: '1',
        isDevelopment: true,
        serviceState: 'running',
        serviceFailureCode: null,
        serviceFailureSummary: null,
        checks,
        rings: [],
      }),
      runDoctor: async (includeConnectivity = false) => ({
        ranAt: '2026-12-07T00:00:00.000Z',
        serviceEpoch: 1,
        durationMs: 0,
        includeConnectivity,
        checks: [],
      }),
      previewBundle: vi.fn(),
      exportBundle: vi.fn(),
      startLiveProbe: vi.fn(),
      stopLiveProbe: vi.fn(),
      onLiveProbeEvent: () => () => {},
      restartService: vi.fn(),
    },
  };
  return vi.mocked(desktop.settings.openSection);
}

afterEach(async () => {
  vi.unstubAllGlobals();
  await changeAppLanguage('en');
});

it.each([
  {
    locale: 'en',
    labels: [
      'WebView2 Evergreen',
      'Microphone privacy',
      'Administrator windows',
      'OCR languages',
      'Startup apps',
      'App automation (UI Automation)',
      'Screen capture',
    ],
    native: 'Open Windows Settings',
    internal: 'Open settings',
  },
  {
    locale: 'zh-CN',
    labels: [
      'WebView2 Evergreen',
      '麦克风隐私',
      '管理员窗口',
      'OCR 语言',
      '启动应用',
      '应用自动化（UI Automation）',
      '屏幕采集',
    ],
    native: '打开 Windows 设置',
    internal: '前往对应设置',
  },
] as const)(
  'localizes Doctor rows and routes remediation in $locale',
  async ({ locale, labels, native, internal }) => {
    await changeAppLanguage(locale);
    const openSection = install();
    const navigate = vi.fn();
    render(
      <SettingsNavigationContext value={navigate}>
        <TooltipProvider>
          <DiagnosticsSettings />
        </TooltipProvider>
      </SettingsNavigationContext>,
    );
    expect(await screen.findByText(labels[0])).toBeVisible();
    for (const label of labels) expect(screen.getByText(label)).toBeVisible();
    for (const [row, section] of [
      [labels[1], 'system-microphone'],
      [labels[3], 'system-language'],
      [labels[4], 'system-startup'],
    ] as const) {
      fireEvent.click(
        within(screen.getByText(row).closest('li')!).getByRole('button', { name: native }),
      );
      expect(openSection).toHaveBeenLastCalledWith(section);
    }
    expect(openSection).toHaveBeenCalledTimes(3);
    expect(navigate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: internal }));
    expect(navigate).toHaveBeenCalledExactlyOnceWith('computer');
    expect(openSection).toHaveBeenCalledTimes(3);

    const unknown = screen.getByText(/windows\.unrecognized/).closest('li')!;
    expect(within(unknown).queryByRole('button', { name: native })).toBeNull();
    expect(within(unknown).queryByRole('button', { name: internal })).toBeNull();
  },
);
