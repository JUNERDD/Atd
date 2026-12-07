import { act, fireEvent, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { DesktopBridge } from '../../client/contract';
import { useShortcutCapture } from './use-shortcut-capture';

/** Starts recording from a native response that suspends the shell shortcuts. */
async function record(platform: 'darwin' | 'win32' = 'darwin') {
  const release = vi.fn();
  const bridge: Pick<DesktopBridge, 'platform' | 'beginShortcutRecording'> = {
    platform,
    beginShortcutRecording: async () => release,
  };
  window.desktop = bridge as DesktopBridge;
  const onRecorded = vi.fn();
  const onCancel = vi.fn();
  const { result } = renderHook(() =>
    useShortcutCapture({ doubleTap: true, onRecorded, onCancel }),
  );
  act(() => result.current.start());
  await waitFor(() => expect(result.current.isRecording).toBe(true));
  return { result, release, onRecorded, onCancel };
}

describe('shortcut capture', () => {
  it.each([
    ['Control', 'ControlLeft', 'ctrlKey', 'Control'],
    ['Alt', 'AltLeft', 'altKey', 'Alt'],
    ['Shift', 'ShiftLeft', 'shiftKey', 'Shift'],
  ] as const)(
    'records a Windows %s double-tap after native suspension',
    async (key, code, flag, modifier) => {
      const { result, release, onRecorded } = await record('win32');
      expect(result.current.doubleTap).toBe(true);
      for (let tap = 0; tap < 2; tap++) {
        fireEvent.keyDown(document.body, { key, code, [flag]: true });
        expect(onRecorded).not.toHaveBeenCalled();
        fireEvent.keyUp(document.body, { key, code, [flag]: false });
      }
      expect(onRecorded).toHaveBeenCalledExactlyOnceWith(`DoubleTap+${modifier}`);
      expect(release).toHaveBeenCalledOnce();
      expect(result.current.doubleTap).toBe(false);
    },
  );

  it('rejects overlapping Windows Ctrl sides, then accepts two independent taps', async () => {
    const { release, onRecorded } = await record('win32');
    const press = (code: string) =>
      fireEvent.keyDown(document.body, { key: 'Control', code, ctrlKey: true });
    const lift = (code: string, ctrlKey = false) =>
      fireEvent.keyUp(document.body, { key: 'Control', code, ctrlKey });
    press('ControlLeft');
    press('ControlRight');
    lift('ControlRight', true);
    lift('ControlLeft');
    press('ControlRight');
    lift('ControlRight');
    expect(onRecorded).not.toHaveBeenCalled();
    press('ControlLeft');
    lift('ControlLeft');
    expect(onRecorded).toHaveBeenCalledExactlyOnceWith('DoubleTap+Control');
    expect(release).toHaveBeenCalledOnce();
  });

  it('clears a physical Ctrl release while Win is held before accepting a Shift double-tap', async () => {
    const { onRecorded } = await record('win32');
    fireEvent.keyDown(document.body, { key: 'Control', code: 'ControlLeft', ctrlKey: true });
    fireEvent.keyDown(document.body, {
      key: 'Meta',
      code: 'MetaLeft',
      metaKey: true,
      ctrlKey: true,
    });
    fireEvent.keyUp(document.body, { key: 'Control', code: 'ControlLeft', metaKey: true });
    fireEvent.keyUp(document.body, { key: 'Meta', code: 'MetaLeft' });
    expect(onRecorded).not.toHaveBeenCalled();
    for (let press = 0; press < 2; press++) {
      fireEvent.keyDown(document.body, { key: 'Shift', code: 'ShiftRight', shiftKey: true });
      fireEvent.keyUp(document.body, { key: 'Shift', code: 'ShiftRight' });
    }
    expect(onRecorded).toHaveBeenCalledExactlyOnceWith('DoubleTap+Shift');
  });

  it('cancels Windows modifier taps when the pointer presses between them', async () => {
    const { onRecorded } = await record('win32');
    function tap() {
      fireEvent.keyDown(document.body, { key: 'Alt', code: 'AltLeft', altKey: true });
      fireEvent.keyUp(document.body, { key: 'Alt', code: 'AltLeft', altKey: false });
    }
    tap();
    fireEvent.pointerDown(document.body);
    tap();
    expect(onRecorded).not.toHaveBeenCalled();
    tap();
    expect(onRecorded).toHaveBeenCalledExactlyOnceWith('DoubleTap+Alt');
  });

  it('keeps Windows modifier capture off when native suspension is unavailable', async () => {
    const bridge: Pick<DesktopBridge, 'platform' | 'beginShortcutRecording'> = {
      platform: 'win32',
      beginShortcutRecording: async () => {
        throw new Error('Unavailable');
      },
    };
    window.desktop = bridge as DesktopBridge;
    const onUnavailable = vi.fn();
    const onRecorded = vi.fn();
    const { result } = renderHook(() =>
      useShortcutCapture({ doubleTap: true, onUnavailable, onRecorded }),
    );
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      act(() => result.current.start());
      await waitFor(() => expect(onUnavailable).toHaveBeenCalledOnce());
      expect(result.current.doubleTap).toBe(false);
      expect(result.current.isRecording).toBe(false);
      expect(onRecorded).not.toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });

  it('records the physical key with the modifiers held and resumes native shortcuts', async () => {
    const { result, release, onRecorded } = await record();
    // On AZERTY the key a US layout prints Q types "a"; the shell registers the physical key.
    fireEvent.keyDown(document.body, { key: 'a', code: 'KeyQ', metaKey: true, shiftKey: true });
    expect(onRecorded).toHaveBeenCalledExactlyOnceWith('CommandOrControl+Shift+Q');
    expect(release).toHaveBeenCalledOnce();
    expect(result.current.isRecording).toBe(false);
  });

  it.each([
    ['a keypad key', { key: '1', code: 'Numpad1', metaKey: true }],
    ['a key without a physical code', { key: 'k', code: '', metaKey: true }],
  ])('completes with nothing for %s', async (_case, init) => {
    const { release, onRecorded } = await record();
    fireEvent.keyDown(document.body, init);
    expect(onRecorded).toHaveBeenCalledExactlyOnceWith(null);
    expect(release).toHaveBeenCalledOnce();
  });

  it('records Backspace as a key rather than clearing the shortcut', async () => {
    const { onRecorded } = await record();
    fireEvent.keyDown(document.body, { key: 'Backspace', code: 'Backspace' });
    expect(onRecorded).toHaveBeenCalledExactlyOnceWith('Backspace');
  });

  it('cancels once on Tab and leaves the focus move to the browser', async () => {
    const { result, release, onRecorded, onCancel } = await record();
    expect(fireEvent.keyDown(document.body, { key: 'Tab', code: 'Tab' })).toBe(true);
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onRecorded).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
    expect(result.current.isRecording).toBe(false);
  });

  it('cancels once on Escape without the key reaching the page', async () => {
    const { onRecorded, onCancel } = await record();
    const page = vi.fn();
    document.addEventListener('keydown', page);
    try {
      expect(fireEvent.keyDown(document.body, { key: 'Escape', code: 'Escape' })).toBe(false);
    } finally {
      document.removeEventListener('keydown', page);
    }
    expect(page).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onRecorded).not.toHaveBeenCalled();
  });
});
