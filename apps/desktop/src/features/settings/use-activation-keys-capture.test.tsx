import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installBridge } from '../../../tests/app-test-bridge';
import { initialTestSettings } from '../../../tests/app-test-settings';
import type { DesktopBridge } from '../../client/contract';
import { SelectionToolbarActivationRows } from './selection-toolbar-activation';
import { useActivationKeysCapture } from './use-activation-keys-capture';
import { useSelectionToolbarSettings } from './use-selection-toolbar-settings';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function SelectionToolbarActivationFixture({ platform }: { platform: 'darwin' | 'win32' }) {
  const snapshot = {
    ...initialTestSettings(),
    accessibilityTrusted: true,
    selectionToolbar: {
      ...initialTestSettings().selectionToolbar,
      enabled: true,
      activation: 'hold' as const,
      activationKeys: platform === 'win32' ? (['control'] as const) : (['command'] as const),
    },
  };
  const settings = useSelectionToolbarSettings({
    ...snapshot,
    selectionToolbar: {
      ...snapshot.selectionToolbar,
      activationKeys: [...snapshot.selectionToolbar.activationKeys],
    },
  });
  return (
    <ul>
      <SelectionToolbarActivationRows settings={settings} />
    </ul>
  );
}

describe('activation keys capture availability', () => {
  it('calls onUnavailable when Windows rejects native shortcut suspension', async () => {
    const bridge: Pick<DesktopBridge, 'platform' | 'beginShortcutRecording'> = {
      platform: 'win32',
      beginShortcutRecording: async () => {
        throw new Error('Global shortcuts are unavailable.');
      },
    };
    window.desktop = bridge as DesktopBridge;
    const onCapture = vi.fn();
    const onUnavailable = vi.fn();
    const { result } = renderHook(() => useActivationKeysCapture(onCapture, onUnavailable));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      act(() => result.current.start());
      await waitFor(() => expect(onUnavailable).toHaveBeenCalledOnce());
      expect(result.current.recording).toBe(false);
      expect(onCapture).not.toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });

  it('shows the recording-unavailable alert in Selection Toolbar settings on Windows', async () => {
    vi.stubGlobal('__atdPlatform', 'win32');
    installBridge();
    window.desktop = {
      ...window.desktop!,
      platform: 'win32',
      beginShortcutRecording: vi.fn(async () => {
        throw new Error('Global shortcuts are unavailable.');
      }),
    };
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      render(<SelectionToolbarActivationFixture platform="win32" />);
      const recorder = screen.getByRole('button', { name: /Activation keys/ });
      fireEvent.click(recorder);
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(
        'Shortcut recording is unavailable. Focus Atd and try again.',
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  it('keeps macOS Selection Toolbar error empty when native suspension rejects', async () => {
    vi.stubGlobal('__atdPlatform', 'darwin');
    installBridge();
    const beginShortcutRecording = vi.fn(async () => {
      throw new Error('Unavailable');
    });
    window.desktop = {
      ...window.desktop!,
      platform: 'darwin',
      beginShortcutRecording,
    };
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      render(<SelectionToolbarActivationFixture platform="darwin" />);
      const recorder = screen.getByRole('button', { name: /Activation keys/ });
      fireEvent.click(recorder);
      await waitFor(() => expect(beginShortcutRecording).toHaveBeenCalledOnce());
      expect(screen.queryByRole('alert')).toBeNull();
    } finally {
      consoleError.mockRestore();
    }
  });
});
