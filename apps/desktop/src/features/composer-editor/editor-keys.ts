import { Prec } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { history, historyKeymap, insertNewline, standardKeymap } from '@codemirror/commands';
import { matchesAccelerator } from '../../lib/shortcuts';
import { isPrimaryModifier, rendererPlatform } from '../../window-state';
import type { QuickPanelHandle } from '../quick-panel/use-quick-panel';

/** What key routing reads from React; every call returns the latest rendered value. */
export interface KeyRouting {
  panel(): QuickPanelHandle | null;
  shortcuts(): { sendMessage: string; newLine: string };
  platform: string;
  send(): void;
  /** Moves focus out of the empty composer, above it (-1) or below (1); false keeps the key. */
  leave(direction: -1 | 1): boolean;
}

/** Plain Enter inserts a newline like a textarea when no shortcut claims it, never mid-composition. */
const newline = (view: EditorView) => !view.compositionStarted && insertNewline(view);

function composingKey(event: KeyboardEvent, view: EditorView): boolean {
  return event.isComposing || event.keyCode === 229 || view.composing;
}

/**
 * An open quick panel takes unmodified ↑/↓/Enter/Tab and primary-modifier ↑/↓, which jump between its
 * groups as in Spotlight; false leaves the key to the editor (the panel is closed, or no option is
 * active for Enter and Tab). Keys of an IME composition never reach the panel.
 */
export function routePanelKey(
  event: KeyboardEvent,
  view: EditorView,
  panel: QuickPanelHandle | null,
  platform: string = rendererPlatform(),
): boolean {
  if (!panel || composingKey(event, view)) return false;
  const secondary = platform === 'darwin' ? event.ctrlKey : event.metaKey;
  if (event.altKey || secondary || event.shiftKey) return false;
  const vertical = event.key === 'ArrowUp' || event.key === 'ArrowDown';
  const delta = event.key === 'ArrowUp' ? -1 : 1;
  if (isPrimaryModifier(event, platform)) return vertical && panel.jump(delta);
  if (vertical) return panel.move(delta);
  return (event.key === 'Enter' || event.key === 'Tab') && panel.select();
}

/** Unmodified ↑ (-1) or ↓ (1) in an empty prompt, which may leave it; a chip makes it non-empty. */
function leaveDirection(event: KeyboardEvent, view: EditorView): -1 | 1 | null {
  if (view.state.doc.length > 0) return null;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null;
  if (event.key === 'ArrowUp') return -1;
  return event.key === 'ArrowDown' ? 1 : null;
}

/**
 * Keys reach the composer in one order: an IME composition keeps every key; an open quick panel
 * takes ↑/↓/Enter/Tab and primary-modifier ↑/↓; with it closed, unmodified ↑/↓ in an empty prompt may leave the
 * composer for what its host lists around it; then the user's send and newline shortcuts, matched
 * on physical keys like the rest of the panel's shortcuts. Esc is never bound here: the quick
 * panel's popover or the panel-level handler owns it.
 */
function routeKey(event: KeyboardEvent, view: EditorView, routing: KeyRouting): boolean {
  if (composingKey(event, view)) return false;
  const panel = routing.panel();
  if (routePanelKey(event, view, panel, routing.platform)) return true;
  const direction = panel ? null : leaveDirection(event, view);
  if (direction !== null && routing.leave(direction)) return true;
  const { sendMessage, newLine } = routing.shortcuts();
  if (matchesAccelerator(event, sendMessage, routing.platform)) {
    // Holding the key never repeats a send; the default newline stays suppressed.
    if (!event.repeat) routing.send();
    return true;
  }
  if (matchesAccelerator(event, newLine, routing.platform)) return insertNewline(view);
  return false;
}

/**
 * History plus the standard editing keys without `defaultKeymap`, whose Esc binding
 * (`simplifySelection`) would swallow the panel's Esc and whose Mod-f and Tab bindings do not
 * belong in a prompt field.
 */
export function composerKeys(routing: KeyRouting) {
  return [
    history(),
    Prec.highest(
      EditorView.domEventHandlers({ keydown: (event, view) => routeKey(event, view, routing) }),
    ),
    keymap.of([
      ...standardKeymap.filter((binding) => binding.key !== 'Enter'),
      { key: 'Enter', run: newline, shift: newline },
      ...historyKeymap,
    ]),
  ];
}
