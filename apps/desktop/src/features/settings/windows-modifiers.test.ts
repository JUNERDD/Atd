import { describe, expect, it } from 'vitest';
import { isPrimaryModifier } from '../../window-state';
import { modifierDoubleTap } from './modifier-double-tap';
import { activationKeysFromTokens } from './use-activation-keys-capture';
import { activationAccelerator } from './use-selection-toolbar-settings';

describe('Windows shortcut modifiers', () => {
  it('uses Ctrl as the primary modifier on Windows and Command on macOS', () => {
    expect(isPrimaryModifier({ ctrlKey: true, metaKey: false }, 'win32')).toBe(true);
    expect(isPrimaryModifier({ ctrlKey: true, metaKey: false }, 'darwin')).toBe(false);
    expect(isPrimaryModifier({ ctrlKey: false, metaKey: true }, 'win32')).toBe(false);
    expect(isPrimaryModifier({ ctrlKey: false, metaKey: true }, 'darwin')).toBe(true);
  });

  it('records Ctrl, Alt and Shift in contract order after the service advertises Ctrl', () => {
    const supported = ['option', 'command', 'shift', 'control'];
    expect(activationKeysFromTokens(['shift', 'ctrl', 'alt'], 'win32', supported)).toEqual([
      'option',
      'shift',
      'control',
    ]);
    expect(activationKeysFromTokens(['meta'], 'win32', supported)).toBeNull();
    expect(activationKeysFromTokens(['ctrl'], 'darwin', supported)).toBeNull();
    expect(activationKeysFromTokens(['ctrl'], 'win32', ['option', 'command', 'shift'])).toBeNull();
    expect(activationAccelerator(['option', 'shift', 'control'], 'win32')).toBe(
      'Control+Alt+Shift',
    );
  });

  it.each([
    ['Meta', 'metaKey', null],
    ['Control', 'ctrlKey', 'Control'],
  ] as const)(
    'interprets a Windows %s double-tap only when the modifier is eligible',
    (key, flag, expected) => {
      const tap = modifierDoubleTap('win32');
      const event = (down: boolean, timeStamp: number) => ({
        type: down ? 'keydown' : 'keyup',
        key,
        code: `${key}Left`,
        repeat: false,
        metaKey: false,
        altKey: false,
        ctrlKey: false,
        shiftKey: false,
        timeStamp,
        [flag]: down,
      });
      expect(tap(event(true, 0))).toBeNull();
      expect(tap(event(false, 50))).toBeNull();
      expect(tap(event(true, 100))).toBeNull();
      expect(tap(event(false, 150))).toBe(expected);
    },
  );
  it('counts both sides of a modifier before accepting a lone tap', () => {
    const follow = modifierDoubleTap('win32');
    const event = (
      code: string,
      type: 'keydown' | 'keyup',
      ctrlKey: boolean,
      timeStamp: number,
    ) => ({
      type,
      code,
      ctrlKey,
      timeStamp,
      key: 'Control',
      repeat: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
    });
    expect(follow(event('ControlLeft', 'keydown', true, 0))).toBeNull();
    expect(follow(event('ControlRight', 'keydown', true, 50))).toBeNull();
    expect(follow(event('ControlLeft', 'keyup', true, 75))).toBeNull();
    expect(follow(event('ControlRight', 'keyup', false, 100))).toBeNull();
    expect(follow(event('ControlLeft', 'keydown', true, 125))).toBeNull();
    expect(follow(event('ControlLeft', 'keyup', false, 150))).toBeNull();
  });
});
