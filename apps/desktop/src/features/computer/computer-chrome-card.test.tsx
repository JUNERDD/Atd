import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installBridge } from '../../../tests/app-test-bridge';
import type {
  ComputerBridge,
  ComputerChromeState,
  ComputerShellState,
} from '../../client/computer-contract';
import * as toastStore from '../../components/toast-store';
import { ComputerChromeGuide } from './computer-chrome-guide';

const EXTENSION_ID = 'eolengaocpdgjapbjdfpfcokjpgjaedi';

function makeShell(chrome: Partial<ComputerChromeState> = {}): ComputerShellState {
  return {
    host: 'ready',
    pointerVisible: false,
    typing: true,
    typingAnimation: true,
    engines: [],
    unsettled: { count: 0, actionIds: [] },
    previews: [],
    captureConsent: null,
    postEventAccess: true,
    chrome: {
      hostManifest: 'installed',
      browsers: [],
      extensionIds: { expected: EXTENSION_ID },
      extensionFolder: {
        status: 'installed',
        path: '/Users/user/Library/Application Support/com.junerdd.ai/Atd for Chrome',
      },
      connections: [],
      ...chrome,
    },
  };
}

function installComputerBridge(overrides: Partial<ComputerBridge> = {}) {
  installBridge();
  const refreshChrome = vi.fn(async () => {});
  const revealChromeFolder = vi.fn(async () => {});
  const disconnectChrome = vi.fn(async () => {});
  const computer: ComputerBridge = {
    applicationIcon: vi.fn(async () => null),
    listApplications: vi.fn(async () => []),
    status: vi.fn(async () => ({
      host: { state: 'ready' as const, profiles: [] },
      bindings: [],
      busy: [],
    })),
    removeBinding: vi.fn(async () => ({ invalidatedAutomationIds: [] })),
    stopAll: vi.fn(async () => ({ stoppedRunIds: [] })),
    progress: vi.fn(async () => []),
    onProgress: () => () => {},
    onState: () => () => {},
    showPreview: vi.fn(async () => ({ shown: true })),
    onChange: () => () => {},
    prepareBrowser: vi.fn(),
    prepareApplication: vi.fn(),
    unresolvedFacts: vi.fn(async () => []),
    resolveFacts: vi.fn(),
    primeCaptureConsent: vi.fn(),
    acknowledgeUnsettled: vi.fn(async () => {}),
    openProfile: vi.fn(async () => {}),
    setPointerVisible: vi.fn(async () => {}),
    setTyping: vi.fn(async () => {}),
    disconnectChrome,
    refreshChrome,
    revealChromeFolder,
    openChromeExtensions: vi.fn(async () => {}),
    pickApp: vi.fn(async () => null),
    ...overrides,
  };
  window.desktop = { ...window.desktop!, computer };
  return { computer, refreshChrome, revealChromeFolder, disconnectChrome };
}

async function openGuide(shell: ComputerShellState | null) {
  const view = render(<ComputerChromeGuide shell={shell} />);
  await userEvent.click(screen.getByRole('button', { name: 'Setup guide…' }));
  return view;
}

describe('ComputerChromeGuide', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    {
      hostManifest: 'installed' as const,
      title: 'Ready to connect',
      description: /Your browsers can reach Atd\./,
    },
    {
      hostManifest: 'chromeMissing' as const,
      title: 'No compatible browser found',
      description: /Open a Chromium browser .* then click Refresh\./,
    },
    {
      hostManifest: 'blockedLocation' as const,
      title: 'Move Atd to Applications',
      description: /Browsers can’t start Atd from where it is now/,
    },
    {
      hostManifest: 'failed' as const,
      title: 'Couldn’t set up the browser connection',
      description: /Click Refresh or reopen Atd to try again\./,
    },
  ])(
    'renders the $hostManifest host manifest state without the extension ID',
    async ({ hostManifest, title, description }) => {
      await openGuide(makeShell({ hostManifest }));

      expect(screen.getByText(title)).toBeVisible();
      expect(screen.getByText(description)).toBeVisible();
      expect(screen.queryByText(new RegExp(EXTENSION_ID))).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Refresh' })).toBeVisible();
    },
  );

  it('omits the browsers line when empty and renders the comma-joined list with hover title when populated', async () => {
    const { rerender } = await openGuide(makeShell({ browsers: [] }));
    expect(screen.queryByTitle(/^Browsers:/)).not.toBeInTheDocument();

    rerender(
      <ComputerChromeGuide shell={makeShell({ browsers: ['Arc', 'Aside', 'Google Chrome'] })} />,
    );
    const detail = screen.getByText('Arc, Aside, Google Chrome');
    expect(detail).toBeVisible();
    expect(detail).toHaveAttribute('title', 'Browsers: Arc, Aside, Google Chrome');
  });

  it('calls refreshChrome with loading state while pending and recovers when resolved', async () => {
    let finishRefresh!: () => void;
    const refreshChrome = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishRefresh = resolve;
        }),
    );
    installComputerBridge({ refreshChrome });

    await openGuide(makeShell({ hostManifest: 'installed', browsers: ['Aside'] }));

    const user = userEvent.setup();
    const button = screen.getByRole('button', { name: 'Refresh' });
    expect(button).toBeEnabled();
    expect(button).not.toHaveAttribute('aria-busy');

    await user.click(button);

    expect(refreshChrome).toHaveBeenCalledTimes(1);
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button.querySelector('[data-slot="spinner"]')).not.toBeNull();

    // Clicking again while disabled / in flight must not trigger another refresh.
    await user.click(button);
    expect(refreshChrome).toHaveBeenCalledTimes(1);

    finishRefresh();

    await waitFor(() => {
      expect(button).toBeEnabled();
      expect(button).not.toHaveAttribute('aria-busy');
      expect(button.querySelector('[data-slot="spinner"]')).toBeNull();
    });
  });

  it('shows an error toast and clears loading state when refreshChrome rejects', async () => {
    const failure = new Error('Native messaging manifest write failed');
    const refreshChrome = vi.fn(async () => {
      throw failure;
    });
    installComputerBridge({ refreshChrome });
    const toastSpy = vi.spyOn(toastStore, 'showErrorToast').mockImplementation(() => {});

    await openGuide(makeShell({ hostManifest: 'failed' }));

    const user = userEvent.setup();
    const button = screen.getByRole('button', { name: 'Refresh' });
    await user.click(button);

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(failure);
      expect(button).toBeEnabled();
      expect(button).not.toHaveAttribute('aria-busy');
    });
  });

  it('shows browser-agnostic install steps before any profile connects and hides status when shell is null', async () => {
    await openGuide(null);

    expect(screen.getByText('Connect a browser profile')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Refresh' })).not.toBeInTheDocument();
  });
});
