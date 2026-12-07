import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TooltipProvider } from '@atd/ui/components/tooltip';
import { expect, it, vi } from 'vitest';
import { installBridge } from '../../../../tests/app-test-bridge';
import { fixtureCommands } from '../../../../tests/command-fixtures';
import type { FocusWriteBridge } from '../../../client/agent/bridge';
import { showToast } from '../../../components/toast-store';
import { changeAppLanguage, initialLanguageReady } from '../../../i18n';
import { trackCommandRun } from '../command-results';
import { assistantBlock, makeDetail, userBlock } from './fixtures';
import { Transcript } from './transcript';

vi.mock('../../../components/toast-store', async (original) => ({
  ...(await original<typeof import('../../../components/toast-store')>()),
  showToast: vi.fn(),
}));

it('keeps the clipboard after unconfirmed Windows Insert and copies on explicit request', async () => {
  await initialLanguageReady;
  await changeAppLanguage('en');
  const { api } = installBridge();
  const offer = { app: 'Editor', replaces: false };
  const write = vi.fn<FocusWriteBridge['write']>().mockResolvedValue({
    ok: false,
    reason: 'interrupted',
  });
  Object.assign(window.desktop!, { platform: 'win32' });
  window.desktop!.agent!.focusWrite = { offer: () => offer, onOffer: () => () => {}, write };
  const answer = 'Complete answer';
  const detail = makeDetail({ blocks: [userBlock(), assistantBlock({ text: answer })] });
  trackCommandRun(
    {
      command: fixtureCommands()[0]!,
      input: detail.task.runs[0]!.snapshot.input,
      notice: '',
      output: { action: 'replaceSelection', review: true },
      target: { id: 'review-target', app: 'Editor', writable: true },
    },
    detail,
  );

  render(
    <TooltipProvider>
      <Transcript detail={detail} onAttach={vi.fn()} />
    </TooltipProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Insert in Editor' }));
  await waitFor(() =>
    expect(showToast).toHaveBeenCalledWith({
      kind: 'warning',
      text: expect.stringContaining('Some text may already be there'),
    }),
  );
  expect(write).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ mode: 'cursor', text: answer }),
  );
  expect(api.copy).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Copy response' }));
  await waitFor(() => expect(api.copy).toHaveBeenCalledExactlyOnceWith(answer));
});
