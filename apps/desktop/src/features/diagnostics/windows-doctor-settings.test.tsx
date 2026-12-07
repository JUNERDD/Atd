import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { TooltipProvider } from '@atd/ui/components/tooltip';
import { afterEach, expect, it, vi } from 'vitest';
import { installBridge } from '../../../tests/app-test-bridge';
import type { ShellDoctorReport } from '../../client/diagnostics-contract';
import { changeAppLanguage } from '../../i18n';
import { WindowsReadinessStep } from '../onboarding/step-windows-readiness';
import { SettingsNavigationContext } from '../settings/settings-navigation';
import { DiagnosticsSettings } from './diagnostics-settings';

type Check = ShellDoctorReport['checks'][number];

function check(
  id: string,
  settingsSection?: string,
  reasonCode = 'not_granted',
  status: Check['status'] = 'warn',
): Check {
  return {
    id,
    layer: 'shell_and_toolchain',
    status,
    reasonCode,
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
  check('windows.webview2', undefined, 'available', 'pass'),
  check('windows.microphone', 'system-microphone', 'unavailable'),
  check('windows.uipi', undefined, 'target_required', 'skipped'),
  check('windows.ocr_languages', 'system-language', 'language_pack_missing'),
  check('windows.startup', 'system-startup', 'observed', 'pass'),
  check('windows.uia', undefined, 'available', 'pass'),
  check('windows.capture', undefined, 'available', 'pass'),
  check('windows.signature', undefined, 'available', 'pass'),
  check('windows.installation', undefined, 'available', 'pass'),
  check('windows.architecture', undefined, 'available', 'pass'),
  check('windows.proxy', undefined, 'automatic_proxy_unsupported'),
  check('windows.root_store', undefined, 'available', 'pass'),
  check('windows.crash_dumps', undefined, 'unavailable'),
  check('windows.chrome_host', undefined, 'probe_unavailable', 'skipped'),
  check('native.chrome_extension_channel', 'computer'),
  check('windows.unrecognized', 'system-unrecognized'),
];

const longCheckIds = [
  'windows.future_startup_provider_configuration_check_unavailable',
  'w9'.repeat(48),
  'a' + '-'.repeat(95),
];

function install(reportChecks = checks) {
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
        checks: reportChecks,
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
      'App signature',
      'App installation',
      'Process and system architecture',
      'Windows proxy',
      'Windows root certificate store',
      'Windows crash dump folder',
      'Chrome native messaging host',
    ],
    reasons: [
      'A WebView2 runtime was found.',
      'Windows denied microphone access.',
      'This check requires a specific target window.',
      'Atd read the current Windows startup setting.',
      'Atd read the process and system architectures.',
      'Atd needs a supported manual HTTP proxy with this Windows configuration.',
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
      '应用签名',
      '应用安装',
      '进程与系统架构',
      'Windows 代理',
      'Windows 根证书存储',
      'Windows 崩溃转储文件夹',
      'Chrome 原生消息宿主',
    ],
    reasons: [
      '已找到 WebView2 运行时。',
      'Windows 拒绝了麦克风访问。',
      '需要指定目标窗口才能完成此项检查。',
      'Atd 已读取当前的 Windows 启动设置。',
      'Atd 已读取进程和系统架构。',
      '当前 Windows 配置需要为 Atd 提供受支持的手动 HTTP 代理。',
    ],
    native: '打开 Windows 设置',
    internal: '前往对应设置',
  },
] as const)(
  'localizes Doctor rows and routes remediation in $locale',
  async ({ locale, labels, reasons, native, internal }) => {
    await changeAppLanguage(locale);
    const openSection = install([
      ...checks,
      ...longCheckIds.map((id) => check(id, undefined, 'provider_unavailable', 'skipped')),
    ]);
    const navigate = vi.fn();
    render(
      <SettingsNavigationContext value={navigate}>
        <TooltipProvider>
          <DiagnosticsSettings />
        </TooltipProvider>
      </SettingsNavigationContext>,
    );
    expect(await screen.findByTitle(labels[0])).toBeVisible();
    for (const label of labels) expect(screen.getByTitle(label)).toHaveTextContent(label);
    for (const reason of reasons) expect(screen.getByText(reason)).toBeVisible();
    const microphoneTitle = screen.getByTitle(labels[1]);
    expect(
      within(microphoneTitle).getByText(locale === 'en' ? 'Attention' : '需留意'),
    ).toBeVisible();
    for (const [row, section] of [
      [labels[1], 'system-microphone'],
      [labels[3], 'system-language'],
      [labels[4], 'system-startup'],
    ] as const) {
      fireEvent.click(
        within(screen.getByTitle(row).closest('li')!).getByRole('button', { name: native }),
      );
      expect(openSection).toHaveBeenLastCalledWith(section);
    }
    expect(openSection).toHaveBeenCalledTimes(3);
    expect(navigate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: internal }));
    expect(navigate).toHaveBeenCalledExactlyOnceWith('computer');
    expect(openSection).toHaveBeenCalledTimes(3);

    const unknown = screen.getByTitle(/windows\.unrecognized/).closest('li')!;
    expect(within(unknown).queryByRole('button', { name: native })).toBeNull();
    expect(within(unknown).queryByRole('button', { name: internal })).toBeNull();

    const [prefix, suffix, status] =
      locale === 'en' ? ['Check (', ')', 'Skipped'] : ['检查项（', '）', '已跳过'];
    for (const id of longCheckIds) {
      const label = prefix + id + suffix;
      const title = screen.getByTitle(label);
      expect(title).toHaveTextContent(label);
      const badge = within(title).getByText(status);
      expect(badge.parentElement?.textContent).toBe(id.at(-1) + suffix + status);
    }
  },
);

const ocrCases = [
  {
    code: 'package_identity_missing',
    status: 'skipped',
    en: 'OCR requires a packaged installation of Atd.',
    zh: 'OCR 需要使用已打包安装的 Atd。',
    section: 'system-language',
    opens: false,
  },
  {
    code: 'package_identity_unknown',
    status: 'skipped',
    en: 'Atd couldn’t read its Windows package identity.',
    zh: 'Atd 无法读取自己的 Windows 包标识。',
    section: 'system-language',
    opens: false,
  },
  {
    code: 'language_pack_missing',
    status: 'warn',
    en: 'No Windows OCR language pack was found. Add a language with OCR support in Windows Settings.',
    zh: '未找到 Windows OCR 语言包。请在 Windows 设置中添加支持 OCR 的语言。',
    section: 'system-language',
    opens: true,
  },
  {
    code: 'language_pack_missing',
    status: 'warn',
    en: 'No Windows OCR language pack was found. Add a language with OCR support in Windows Settings.',
    zh: '未找到 Windows OCR 语言包。请在 Windows 设置中添加支持 OCR 的语言。',
    section: undefined,
    opens: false,
  },
  {
    code: 'language_pack_missing',
    status: 'warn',
    en: 'No Windows OCR language pack was found. Add a language with OCR support in Windows Settings.',
    zh: '未找到 Windows OCR 语言包。请在 Windows 设置中添加支持 OCR 的语言。',
    section: 'system-startup',
    opens: false,
  },
  {
    code: 'language_probe_failed',
    status: 'fail',
    en: 'Atd couldn’t read the Windows OCR languages installed on this device.',
    zh: 'Atd 无法读取此设备上已安装的 Windows OCR 语言。',
    section: 'system-language',
    opens: false,
  },
  {
    code: 'available',
    status: 'pass',
    en: 'Windows OCR languages are available.',
    zh: 'Windows OCR 语言已可用。',
    section: 'system-language',
    opens: false,
  },
] as const;

const reviewLocales = [
  {
    locale: 'en',
    guideAction: 'Open Windows Settings for OCR languages',
    doctorAction: 'Open Windows Settings',
  },
  {
    locale: 'zh-CN',
    guideAction: '打开“OCR 语言”对应的 Windows 设置',
    doctorAction: '打开 Windows 设置',
  },
] as const;

it.each(reviewLocales.flatMap((locale) => ocrCases.map((check) => ({ ...locale, ...check }))))(
  'reports $code in $locale with section $section and opens settings only when declared ($opens)',
  async ({ locale, guideAction, doctorAction, code, status, section, en, zh, opens }) => {
    await changeAppLanguage(locale);
    const openSection = install([check('windows.ocr_languages', section, code, status)]);
    const saveProgress = vi.fn(async () => {});
    render(
      <>
        <div data-testid="welcome-guide">
          <WindowsReadinessStep
            snapshot={null}
            goals={{ hotkey: false, selection: false, screenshot: false, provider: false }}
            focusHeading={false}
            atRest
            saveProgress={saveProgress}
            goTo={vi.fn()}
          />
        </div>
        <div data-testid="doctor-checks">
          <TooltipProvider>
            <DiagnosticsSettings />
          </TooltipProvider>
        </div>
      </>,
    );

    const expected = locale === 'en' ? en : zh;
    const guide = within(screen.getByTestId('welcome-guide'));
    const doctor = within(screen.getByTestId('doctor-checks'));
    const guideRow = within((await guide.findByText(expected)).closest('li')!);
    const doctorRow = within((await doctor.findByText(expected)).closest('li')!);

    if (opens) {
      fireEvent.click(guideRow.getByRole('button', { name: guideAction }));
      await waitFor(() => expect(openSection).toHaveBeenCalledExactlyOnceWith('system-language'));
      expect(saveProgress).toHaveBeenCalledOnce();
      fireEvent.click(doctorRow.getByRole('button', { name: doctorAction }));
      expect(openSection.mock.calls).toEqual([['system-language'], ['system-language']]);
    } else {
      expect(guideRow.queryByRole('button', { name: guideAction })).toBeNull();
      expect(doctorRow.queryByRole('button', { name: doctorAction })).toBeNull();
      expect(openSection).not.toHaveBeenCalled();
    }
  },
);
