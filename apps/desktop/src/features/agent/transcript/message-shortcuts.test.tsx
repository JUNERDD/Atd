import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MessageDial } from '../message-dial/message-dial';
import { MessageEditor } from './message-editor';

afterEach(() => vi.unstubAllGlobals());

it.each([
  { platform: 'darwin', keycap: '↩', aria: 'Meta+Enter', modifier: { metaKey: true } },
  { platform: 'win32', keycap: 'Enter', aria: 'Control+Enter', modifier: { ctrlKey: true } },
])(
  'uses the platform keyboard labels and actions in the $platform message editor and dial',
  async ({ platform, keycap, aria, modifier }) => {
    vi.stubGlobal('__atdPlatform', platform);
    const onSend = vi.fn(async () => {});
    const onDone = vi.fn();
    render(
      <>
        <MessageEditor
          initialText="Revised prompt"
          last
          canSend={() => true}
          onCancel={vi.fn()}
          onSend={onSend}
        />
        <MessageDial
          controls={{
            taskId: 'task',
            prompts: [{ turnId: 'turn', turnIndex: 0, label: 'Prompt' }],
            active: 'turn',
            show: vi.fn(),
            step: vi.fn(),
            viewport: null,
            openFind: vi.fn(),
          }}
          handle={null}
          onDone={onDone}
        />
      </>,
    );
    expect(screen.getByRole('button', { name: 'Send' })).toHaveAttribute('aria-keyshortcuts', aria);
    const editor = screen.getByRole('textbox');
    fireEvent.keyDown(editor, { key: 'Enter', ...modifier, isComposing: true });
    if (platform === 'win32') fireEvent.keyDown(editor, { key: 'Enter', metaKey: true });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(editor, { key: 'Enter', ...modifier });
    await waitFor(() => expect(onSend).toHaveBeenCalledExactlyOnceWith('Revised prompt'));
    expect(screen.getByText(keycap, { selector: 'kbd' })).toBeVisible();
    fireEvent.keyDown(screen.getByRole('slider'), { key: 'Enter' });
    expect(onDone).toHaveBeenCalledOnce();
  },
);
