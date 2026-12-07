import { useHotkeys } from 'react-hotkeys-hook';
import { isComposingKey } from '@atd/ui/lib/ime';
import { rendererPlatform } from '../../window-state';

const ACTIONS = {
  f: 'search',
  '[': 'back',
  ']': 'forward',
  arrowleft: 'back',
  arrowright: 'forward',
} as const;
const MAC_KEYS = ['meta+f', 'meta+[', 'meta+]'];
const WINDOWS_KEYS = ['ctrl+f', 'ctrl+[', 'ctrl+]', 'alt+ArrowLeft', 'alt+ArrowRight'];

type Action = (typeof ACTIONS)[keyof typeof ACTIONS];

/** Text inputs keep their own editing keys; CodeMirror uses ⌘[ and ⌘] to indent. */
const TEXT_ENTRY =
  'input:is(:not([type]), [type="text"], [type="search"], [type="url"], [type="email"], [type="password"], [type="number"]), textarea, select, [contenteditable]:not([contenteditable="false"])';

/** Dialogs own the keyboard while open; the settings drawer is the navigation itself. */
const MODAL = '[role="alertdialog"], [role="dialog"]:not(.settings-drawer)';

const isAction = (key: string | undefined): key is keyof typeof ACTIONS =>
  key !== undefined && Object.hasOwn(ACTIONS, key);

/** A key a control already handled, one an IME is composing, or one typed into text or a dialog. */
function ignored(event: KeyboardEvent) {
  if (event.defaultPrevented || event.repeat || isComposingKey(event)) return true;
  const target = event.target instanceof Element ? event.target : null;
  return Boolean(target?.closest(TEXT_ENTRY) || target?.closest(MODAL));
}

/**
 * The settings window's search and history commands use the platform's shortcuts. Combinations
 * match the character typed and require exactly their specified modifiers. They leave alone a key a control already
 * handled (`defaultPrevented`), keys typed into a text field or an open dialog, and every key
 * while `disabled` (a shortcut is being recorded). Each physical press acts once; other form
 * controls (switches, buttons) still take them.
 */
export function useSettingsKeys(disabled: boolean, actions: Record<Action, () => void>) {
  useHotkeys(
    rendererPlatform() === 'win32' ? WINDOWS_KEYS : MAC_KEYS,
    (_event, hotkey) => {
      const key = hotkey.keys?.[0]?.toLowerCase();
      if (isAction(key)) actions[ACTIONS[key]]();
    },
    {
      enabled: !disabled,
      enableOnFormTags: true,
      ignoreEventWhen: ignored,
      preventDefault: true,
      useKey: true,
    },
  );
}
