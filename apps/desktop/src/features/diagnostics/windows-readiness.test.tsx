import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DesktopBridge } from '../../client/contract';
import type { ShellDoctorReport } from '../../client/diagnostics-contract';
import { ComputerStatusCard } from '../computer/computer-status-card';
import { WindowsReadinessStep, WindowsStartupCard } from '../onboarding/step-windows-readiness';
import { FinishStep } from '../onboarding/step-finish';
import { initialTestSettings } from '../../../tests/app-test-settings';
import { useOnboardingFlow } from '../onboarding/use-onboarding-flow';
import { setWindowActive } from '../../window-state';

type Check = ShellDoctorReport['checks'][number];

function check(id: string, status: Check['status'], metrics: Check['metrics'] = []): Check {
  return { id, status, metrics, layer: 'shell_and_toolchain', durationMs: 0, reasonCode: 'smoke' };
}

function report(checks: Check[]): ShellDoctorReport {
  return {
    capturedAt: '2026-01-01T00:00:00Z',
    appVersion: '1.0.0',
    buildNumber: '1',
    isDevelopment: true,
    serviceState: 'running',
    serviceFailureCode: null,
    serviceFailureSummary: null,
    checks,
    rings: [],
  };
}

function install(shellReport: () => Promise<ShellDoctorReport>) {
  vi.stubGlobal('__atdPlatform', 'win32');
  const openSection = vi.fn(async (_section: string) => {});
  const requestAccessibility = vi.fn();
  const requestScreenRecording = vi.fn();
  window.desktop = {
    platform: 'win32',
    diagnostics: { shellReport },
    settings: { openSection, requestAccessibility, requestScreenRecording },
  } as unknown as DesktopBridge;
  return { openSection, requestAccessibility, requestScreenRecording };
}

const goals = { hotkey: false, selection: false, screenshot: false, provider: false };
const props = {
  goals,
  snapshot: null,
  atRest: true,
  focusHeading: true,
  saveProgress: vi.fn(async () => {}),
  goTo: vi.fn(),
};

afterEach(() => vi.unstubAllGlobals());

describe('Windows renderer readiness smoke', () => {
  it('renders source-backed rows and retries a rejected Windows Settings action', async () => {
    const shellReport = vi.fn(async () =>
      report([
        check('windows.webview2', 'pass', [{ key: 'version', value: '140.0.1' }]),
        check('windows.microphone', 'fail'),
        check('windows.uipi', 'warn'),
        check('windows.ocr_languages', 'skipped'),
      ]),
    );
    const { openSection } = install(shellReport);
    openSection.mockRejectedValueOnce(new Error('Shell refused'));
    render(<WindowsReadinessStep {...props} />);
    expect(await screen.findByText('Version 140.0.1')).toBeVisible();
    expect(screen.getByText('Ready')).toBeVisible();
    expect(screen.getByText('Unavailable')).toBeVisible();
    expect(screen.getByText('Not verified')).toBeVisible();
    expect(screen.getByText('Administrator windows')).toBeVisible();
    const mic = screen.getByRole('button', {
      name: 'Open Windows Settings for Microphone privacy',
    });
    fireEvent.click(mic);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Windows Settings could not be opened.',
    );
    fireEvent.click(mic);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    fireEvent.click(
      screen.getByRole('button', { name: 'Open Windows Settings for OCR languages' }),
    );
    await waitFor(() =>
      expect(openSection.mock.calls).toEqual([
        ['system-microphone'],
        ['system-microphone'],
        ['system-language'],
      ]),
    );
  });

  it('keeps the Windows Computer rows on a report failure, retries and refreshes on activation', async () => {
    const shellReport = vi
      .fn()
      .mockRejectedValueOnce(new Error('Diagnostic call unavailable'))
      .mockResolvedValueOnce(
        report([check('windows.uia', 'pass'), check('windows.capture', 'skipped')]),
      )
      .mockResolvedValueOnce(
        report([check('windows.uia', 'warn'), check('windows.capture', 'pass')]),
      );
    const { requestAccessibility, requestScreenRecording } = install(shellReport);
    render(<ComputerStatusCard status={null} shell={null} snapshot={null} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Windows diagnostics could not be loaded.',
    );
    expect(screen.getAllByText('Not verified')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /accessibility|recording/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText('Ready')).toBeVisible();
    expect(screen.getAllByText('Not verified')).toHaveLength(1);
    act(() => setWindowActive(true));
    expect(await screen.findByText('Check required')).toBeVisible();
    expect(shellReport).toHaveBeenCalledTimes(3);
    expect(requestAccessibility).not.toHaveBeenCalled();
    expect(requestScreenRecording).not.toHaveBeenCalled();
  });

  it('refreshes the finish page after returning from Startup apps and while checking manually', async () => {
    const returned = Promise.withResolvers<ShellDoctorReport>();
    const shellReport = vi
      .fn()
      .mockResolvedValueOnce(
        report([check('windows.startup', 'pass', [{ key: 'enabled', value: 'false' }])]),
      )
      .mockReturnValueOnce(returned.promise)
      .mockRejectedValueOnce(new Error('Could not read current startup state'));
    const { openSection } = install(shellReport);
    render(<FinishStep {...props} snapshot={{ ...initialTestSettings(), openAtLogin: true }} />);

    expect(await screen.findByText('Off')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Open Windows Settings for Startup apps' }));
    await waitFor(() => expect(openSection).toHaveBeenCalledExactlyOnceWith('system-startup'));

    act(() => setWindowActive(true));
    expect(screen.getByText('Checking…')).toBeVisible();
    expect(screen.queryByText('Off')).toBeNull();
    returned.resolve(
      report([check('windows.startup', 'pass', [{ key: 'enabled', value: 'true' }])]),
    );
    expect(await screen.findByText('Starts at sign-in')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText('Not verified')).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent('Windows diagnostics could not be loaded.');
    expect(screen.queryByText('Starts at sign-in')).toBeNull();
    expect(shellReport).toHaveBeenCalledTimes(3);
  });

  it.each([
    [[], 'Not verified'],
    [[check('windows.startup', 'pass')], 'Not verified'],
    [[check('windows.startup', 'pass', [{ key: 'enabled', value: 'unknown' }])], 'Not verified'],
    [[check('windows.startup', 'skipped')], 'Not verified'],
    [[check('windows.startup', 'warn', [{ key: 'enabled', value: 'true' }])], 'Check required'],
    [[check('windows.startup', 'fail')], 'Unavailable'],
  ] as const)(
    'shows the current probe status without guessing whether startup is enabled (%#)',
    async (checks, expected) => {
      install(async () => report([...checks]));
      render(<WindowsStartupCard saveProgress={props.saveProgress} />);
      expect(await screen.findByText(expected)).toBeVisible();
      expect(screen.queryByText('Off')).toBeNull();
      expect(screen.queryByText('Starts at sign-in')).toBeNull();
    },
  );

  it('resumes an earlier screenshot step at Windows readiness and continues to provider setup', async () => {
    install(async () => report([]));
    const { result } = renderHook(() =>
      useOnboardingFlow(
        {
          step: 'screenshot',
          furthest: 'screenshot',
          hotkeyTested: true,
          musicMuted: false,
        },
        true,
        false,
      ),
    );
    expect(result.current.step).toBe('selection');
    act(() => result.current.next());
    await waitFor(() => expect(result.current.step).toBe('provider'));
  });
});
