import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { EditorView } from '@codemirror/view';
import type { CommandLaunch, TaskDetail } from './client/agent/bridge';
import { emptyInput } from './client/agent/task-schema';
import { App } from './App';
import { installBridge } from '../tests/app-test-bridge';
import { fixtureCommands } from '../tests/command-fixtures';
import { preloadAllPanelViews } from './features/agent/panel-view-loaders';
import { loadSettingsSection } from './features/settings/settings-section-loaders';
import { SettingsWindow } from './features/settings/settings-window';
import { chipTable, chipTokens, editorDraft } from './features/composer-editor/chip-state';

beforeAll(async () => {
  await preloadAllPanelViews();
});

function composerView(textbox: HTMLElement) {
  const view = EditorView.findFromDOM(textbox);
  if (!view) throw new Error('The composer editor is not mounted.');
  return view;
}

/** The composer's serialized draft text, read from its CodeMirror view. */
function draftText(textbox: HTMLElement) {
  return editorDraft(composerView(textbox).state).text;
}

/** The task a new chat's first message created: the panel picks its id when it sends. */
function submittedTaskId(api: ReturnType<typeof installBridge>['api']) {
  return vi.mocked(api.submit).mock.calls[0]?.[0].taskId;
}

describe('task panel', () => {
  it('starts with the Figma empty state and disallows a whitespace-only task', async () => {
    const user = userEvent.setup();
    render(<App />);
    expect(screen.getByRole('heading', { name: 'What can I help with?' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Send task' })).toBeDisabled();
    await user.type(screen.getByRole('textbox', { name: 'Task prompt' }), '   ');
    expect(screen.getByRole('button', { name: 'Send task' })).toBeDisabled();
  });

  it('submits through the Agent bridge with Enter, clears the accepted draft, and reopens history', async () => {
    const { api } = installBridge();
    const user = userEvent.setup();
    render(<App />);
    await user.type(screen.getByRole('textbox'), 'Plan my afternoon{Enter}');
    await waitFor(() => expect(api.submit).toHaveBeenCalledOnce());
    expect(await screen.findByRole('heading', { name: 'Plan my afternoon' })).toBeVisible();
    expect(draftText(screen.getByRole('textbox'))).toBe('');
    await user.click(screen.getByRole('button', { name: 'Tasks' }));
    await user.click(screen.getByRole('button', { name: /Plan my afternoon.*starting/ }));
    expect(
      await screen.findByText('Plan my afternoon', { selector: '.message-bubble' }),
    ).toBeVisible();
  });

  it('allows multiline input and never submits while an IME composition is active', async () => {
    const { api } = installBridge();
    const user = userEvent.setup();
    render(<App />);
    const input = screen.getByRole('textbox');
    await user.type(input, 'Line one{Shift>}{Enter}{/Shift}Line two');
    expect(draftText(input)).toBe('Line one\nLine two');
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', isComposing: true });
    expect(api.submit).not.toHaveBeenCalled();
  });

  it('preserves a draft while viewing history and settings', async () => {
    const { open } = installBridge();
    const user = userEvent.setup();
    render(<App />);
    await user.type(screen.getByRole('textbox'), 'A work in progress');
    await user.click(screen.getByRole('button', { name: 'Settings' }));
    expect(open).toHaveBeenCalledOnce();
    await user.click(screen.getByRole('button', { name: 'Tasks' }));
    await user.click(screen.getByRole('button', { name: 'Tasks' }));
    expect(draftText(screen.getByRole('textbox'))).toBe('A work in progress');
  });

  it('attaches files as chips with persistent IDs, drops a deleted chip, and rejects more than ten files', async () => {
    const { api } = installBridge();
    const user = userEvent.setup();
    const files = Array.from({ length: 11 }, (_, index) => ({
      id: `file-${index}`,
      name: `file-${index}.txt`,
      size: 7,
      type: 'text/plain',
    }));
    vi.mocked(api.chooseFiles)
      .mockResolvedValueOnce({ resources: files, failures: [] })
      .mockResolvedValueOnce({ resources: files.slice(0, 2), failures: [] });
    render(<App />);
    // Attach context opens a menu of the context a draft takes; Upload files is the file picker.
    await user.click(screen.getByRole('button', { name: 'Attach context' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Upload files' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Attach at most 10 files.');
    await user.click(screen.getByRole('button', { name: 'Attach context' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Upload files' }));
    const textbox = screen.getByRole('textbox', { name: 'Task prompt' });
    await waitFor(() => expect(draftText(textbox)).toBe('@file-0.txt @file-1.txt '));
    // Deleting a chip's text, as Backspace over the atom does, detaches its file.
    const view = composerView(textbox);
    const [first] = chipTokens(view.state.doc.toString(), view.state.field(chipTable));
    if (!first) throw new Error('The file chips are missing.');
    view.dispatch({ changes: { from: first.from, to: first.to + 1 } });
    await user.click(screen.getByRole('button', { name: 'Send task' }));
    expect(api.submit).toHaveBeenCalledWith(
      expect.objectContaining({ input: expect.objectContaining({ files: [files[1]] }) }),
    );
  });

  it('uses the isolated desktop bridge for pinning, placement and hiding', async () => {
    const { open, setPinned, setPanelPlacement, hide } = installBridge();
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole('button', { name: 'Settings' }));
    expect(open).toHaveBeenCalledOnce();
    const settingsView = render(<SettingsWindow />);
    await user.click(await screen.findByRole('button', { name: 'General' }));
    await user.click(screen.getByRole('switch', { name: 'Always on top' }));
    await waitFor(() => expect(setPinned).toHaveBeenLastCalledWith(false));
    expect(screen.getByRole('switch', { name: 'Always on top' })).not.toBeChecked();
    const placement = screen.getByRole('combobox', { name: 'Where the panel appears' });
    expect(placement).toHaveTextContent('Bottom-right corner');
    // By keyboard: jsdom has no pointer capture for Radix's pointer path.
    placement.focus();
    await user.keyboard('{Enter}');
    (await screen.findByRole('option', { name: 'Last position' })).focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(setPanelPlacement).toHaveBeenLastCalledWith('lastPosition'));
    expect(placement).toHaveTextContent('Last position');
    settingsView.unmount();
    // macOS dismisses the panel through the native traffic lights, so Escape is the only
    // renderer-side path to the hide bridge.
    await user.keyboard('{Escape}');
    expect(hide).toHaveBeenCalledOnce();
  });

  it('opens the settings editor for the prepared command', async () => {
    const { openCommand } = installBridge();
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('button', { name: /Translate selection/ }));
    await user.click(await screen.findByRole('button', { name: 'Command settings' }));
    await waitFor(() => expect(openCommand).toHaveBeenCalledWith('translate'));
  });

  it('deep-links the settings window to one command editor', async () => {
    await loadSettingsSection('commands');
    installBridge();
    const previousHash = window.location.hash;
    window.location.hash = '#settings?commandId=translate';
    try {
      render(<SettingsWindow />);
      // The editor is a code-split chunk (it brings CodeMirror); its first import can take over a
      // second on a cold CI worker.
      expect(
        await screen.findByDisplayValue('Translate selection', undefined, { timeout: 8_000 }),
      ).toBeVisible();
      expect(screen.getByRole('heading', { name: 'Edit command' })).toBeVisible();
    } finally {
      window.location.hash = previousHash;
    }
  }, 10_000);

  it('queues a follow-up with Enter while a run is active', async () => {
    const { api } = installBridge({ status: 'running' });
    const user = userEvent.setup();
    render(<App />);
    await user.type(screen.getByRole('textbox'), 'Plan my afternoon{Enter}');
    await waitFor(() => expect(api.submit).toHaveBeenCalledOnce());
    await user.type(screen.getByRole('textbox'), 'Also buy milk{Enter}');
    await waitFor(() =>
      expect(api.queueMessage).toHaveBeenCalledWith(
        submittedTaskId(api),
        'Also buy milk',
        'followUp',
      ),
    );
    expect(draftText(screen.getByRole('textbox'))).toBe('');
  });

  it('answers a pending input request from the composer', async () => {
    const { api } = installBridge({
      status: 'running',
      requests: [
        {
          kind: 'input',
          id: 'req-1',
          revision: 1,
          taskId: 'test-task',
          runId: 'test-run',
          toolCallId: 'call-1',
          title: 'What is the name?',
          options: [],
        },
      ],
    });
    const user = userEvent.setup();
    render(<App />);
    await user.type(
      screen.getByRole('textbox', { name: 'Task prompt' }),
      'Plan my afternoon{Enter}',
    );
    await waitFor(() => expect(api.submit).toHaveBeenCalledOnce());
    await user.type(screen.getByRole('textbox', { name: 'Task prompt' }), 'Ada{Enter}');
    await waitFor(() =>
      expect(api.answer).toHaveBeenCalledWith(
        'test-task',
        'test-run',
        'req-1',
        {
          answer: 'Ada',
        },
        1,
      ),
    );
  });

  it('shows the permission-tier control on a task view', async () => {
    const { api } = installBridge();
    const user = userEvent.setup();
    render(<App />);
    await user.type(screen.getByRole('textbox'), 'Plan my afternoon{Enter}');
    await waitFor(() => expect(api.submit).toHaveBeenCalledOnce());
    expect(screen.getByRole('button', { name: 'Permission level' })).toBeEnabled();
  });

  it('reveals the starting task immediately on an auto-run command launch before submit settles', async () => {
    const { api } = installBridge();
    const defaultSubmit = vi.mocked(api.submit).getMockImplementation()!;
    let emitLaunch: (launch: CommandLaunch) => void = () => {};
    vi.spyOn(api, 'onLaunch').mockImplementation((listener) => {
      emitLaunch = listener;
      return () => {};
    });
    let resolveSubmit: (value: TaskDetail) => void = () => {};
    vi.mocked(api.submit).mockImplementationOnce(
      (request) =>
        new Promise<TaskDetail>((resolve) => {
          resolveSubmit = () =>
            void defaultSubmit({ ...request, taskId: 'server-extract-task' }).then((detail) =>
              resolve({
                ...detail,
                task: { ...detail.task, title: 'Extract action items' },
              }),
            );
        }),
    );
    const user = userEvent.setup();
    const command = fixtureCommands()[1]!;
    const prepared = {
      command,
      input: { ...emptyInput(), text: 'Ship notes by Friday', arguments: { group_by: 'Owner' } },
      output: { action: 'panel' as const, review: false },
      notice: '',
    };
    render(<App />);
    act(() => {
      emitLaunch({ prepared, autoRun: true });
      emitLaunch({ prepared, autoRun: true });
    });
    expect(screen.getByRole('heading', { name: 'Extract action items' })).toBeVisible();
    expect(window.desktop?.show).toHaveBeenCalledOnce();
    expect(api.submit).toHaveBeenCalledOnce();
    expect(api.submit).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: null, commandId: 'extract' }),
    );
    expect(api.detail).not.toHaveBeenCalled();
    await user.type(screen.getByRole('textbox', { name: 'Task prompt' }), 'Follow-up note');
    await act(async () => resolveSubmit(null as never));
    expect(
      await screen.findByText('Ship notes by Friday', { selector: '.message-bubble' }),
    ).toBeVisible();
    expect(draftText(screen.getByRole('textbox', { name: 'Task prompt' }))).toBe('Follow-up note');
    expect(window.desktop?.show).toHaveBeenCalledOnce();
  });

  it('falls back to the command input view when an auto-run command launch fails', async () => {
    const { api } = installBridge();
    let emitLaunch: (launch: CommandLaunch) => void = () => {};
    vi.spyOn(api, 'onLaunch').mockImplementation((listener) => {
      emitLaunch = listener;
      return () => {};
    });
    vi.mocked(api.submit).mockRejectedValueOnce(new Error('This command is disabled.'));
    const command = fixtureCommands()[1]!;
    const prepared = {
      command,
      input: { ...emptyInput(), text: 'Notes', arguments: { group_by: 'Owner' } },
      output: { action: 'panel' as const, review: false },
      notice: '',
    };
    render(<App />);
    act(() => emitLaunch({ prepared, autoRun: true }));
    expect(await screen.findByText('This command is disabled.')).toBeVisible();
    expect(await screen.findByRole('region', { name: 'Command input' })).toBeVisible();
    expect(window.desktop?.show).toHaveBeenCalledTimes(2);
  });
});
