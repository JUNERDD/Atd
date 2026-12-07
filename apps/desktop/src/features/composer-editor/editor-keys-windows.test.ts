import { EditorView } from '@codemirror/view';
import { expect, it, vi } from 'vitest';
import type { QuickPanelHandle } from '../quick-panel/use-quick-panel';
import { routePanelKey } from './editor-keys';

it('routes Ctrl+arrows to group navigation and keeps Win and IME input out of it', () => {
  const view = new EditorView();
  const jump = vi.fn(() => true);
  const move = vi.fn(() => true);
  const select = vi.fn(() => true);
  const panel = { jump, move, select } satisfies QuickPanelHandle;
  const key = (init: KeyboardEventInit) =>
    routePanelKey(new KeyboardEvent('keydown', init), view, panel, 'win32');
  try {
    expect(key({ key: 'ArrowDown', ctrlKey: true })).toBe(true);
    expect(key({ key: 'ArrowUp', ctrlKey: true })).toBe(true);
    expect(key({ key: 'ArrowUp', metaKey: true })).toBe(false);
    expect(key({ key: 'ArrowDown', ctrlKey: true, isComposing: true })).toBe(false);
    expect(key({ key: 'ArrowDown' })).toBe(true);
    expect(key({ key: 'Enter' })).toBe(true);
    expect(jump.mock.calls).toEqual([[1], [-1]]);
    expect(move).toHaveBeenCalledExactlyOnceWith(1);
    expect(select).toHaveBeenCalledOnce();
  } finally {
    view.destroy();
  }
});
