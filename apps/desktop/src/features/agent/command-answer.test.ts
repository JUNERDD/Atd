import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installBridge } from '../../../tests/app-test-bridge';
import { fixtureCommands } from '../../../tests/command-fixtures';
import type { WriteTarget } from '../../client/agent/bridge';
import { showToast } from '../../components/toast-store';
import { changeAppLanguage, initialLanguageReady } from '../../i18n';
import { actOnAnswer, type WriteRefusal } from './command-answer';
import { commandRun, trackCommandRun, type SettledCommandRun } from './command-results';
import { makeDetail } from './transcript/fixtures';

vi.mock('../../components/toast-store', () => ({ showToast: vi.fn() }));

const answer = 'Complete answer';
const target = { id: 'write-target', app: 'Editor', writable: true } satisfies WriteTarget;
let sequence = 0;

beforeEach(async () => {
  await initialLanguageReady;
  await changeAppLanguage('en');
});

afterEach(() => {
  delete window.desktop;
});

function commandBridge(platform: 'darwin' | 'win32' = 'win32') {
  const { api } = installBridge();
  Object.assign(window.desktop!, { platform });
  const writeText = vi.fn<() => Promise<unknown>>();
  Object.assign(api, { writeText });
  const detail = makeDetail({ blocks: [] });
  const taskRun = detail.task.runs[0]!;
  taskRun.id = `command-answer-${++sequence}`;
  const output = { action: 'replaceSelection', review: false } as const;
  trackCommandRun(
    {
      command: fixtureCommands()[0]!,
      input: taskRun.snapshot.input,
      notice: '',
      output,
      target,
    },
    detail,
  );
  const run = commandRun(taskRun.id)!;
  const settled = { run, status: 'completed', answer } satisfies SettledCommandRun;
  return { api, writeText, settled };
}

const warnings = {
  notTrusted: ['Windows blocked access to Editor', 'Windows 阻止了对 Editor 的访问'],
  targetGone: ['The field in Editor is no longer available', '已无法访问 Editor 的输入框'],
  targetChanged: ['The field in Editor changed', 'Editor 的输入框已变化'],
  noSelection: ['No text is selected in Editor', 'Editor 中没有选中文本'],
  secureInput: ['Secure input is on in Editor', 'Editor 正处于安全输入状态'],
  failed: ['could not confirm what was written into Editor', '无法确认已向 Editor 写入哪些文本'],
  interrupted: ['Some text may already be there', '部分文本可能已写入'],
  unsupportedSelection: [
    'Choose a text insertion point in Editor',
    '请在 Editor 中选择文本插入位置',
  ],
} satisfies Record<WriteRefusal, [string, string]>;

const cases = (Object.keys(warnings) as WriteRefusal[]).flatMap((reason) => [
  { reason, lang: 'en' as const, message: warnings[reason][0] },
  { reason, lang: 'zh-CN' as const, message: warnings[reason][1] },
]);

it.each(cases)(
  'keeps the Windows answer for $reason and warns in $lang',
  async ({ reason, lang, message }) => {
    const { api, writeText, settled } = commandBridge();
    await changeAppLanguage(lang);
    writeText.mockResolvedValue({ ok: false, reason });
    await actOnAnswer(settled);
    expect(writeText).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ target: target.id, mode: 'selection', text: answer }),
    );
    expect(api.copy).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledExactlyOnceWith({
      kind: 'warning',
      text: expect.stringContaining(message),
    });
    expect(commandRun(settled.run.runId)?.target).toEqual(reason === 'targetGone' ? null : target);
  },
);

it.each([
  { lang: 'en' as const, message: warnings.failed[0] },
  { lang: 'zh-CN' as const, message: warnings.failed[1] },
])(
  'keeps the Windows clipboard for a missing or rejected reply in $lang',
  async ({ lang, message }) => {
    const { api, writeText, settled } = commandBridge();
    await changeAppLanguage(lang);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    writeText
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ ok: false, reason: undefined })
      .mockRejectedValueOnce(new Error('Synthetic bridge failure'));
    for (let reply = 0; reply < 3; reply++) await actOnAnswer(settled);
    expect(writeText).toHaveBeenCalledTimes(3);
    expect(api.copy).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledTimes(3);
    for (const call of vi.mocked(showToast).mock.calls) {
      expect(call).toEqual([{ kind: 'warning', text: expect.stringContaining(message) }]);
    }
  },
);

it('copies the answer when Copy is the selected command output on Windows', async () => {
  const { api, writeText, settled } = commandBridge();
  await actOnAnswer({
    ...settled,
    run: { ...settled.run, output: { action: 'copy', review: false } },
  });
  expect(writeText).not.toHaveBeenCalled();
  expect(api.copy).toHaveBeenCalledExactlyOnceWith(answer);
  expect(showToast).toHaveBeenCalledExactlyOnceWith({
    kind: 'info',
    text: 'Answer copied to the clipboard.',
  });
});

it('keeps the macOS interrupted-write clipboard fallback', async () => {
  const { api, writeText, settled } = commandBridge('darwin');
  writeText.mockResolvedValue({ ok: false, reason: 'interrupted' });
  await actOnAnswer(settled);
  expect(api.copy).toHaveBeenCalledExactlyOnceWith(answer);
  expect(showToast).toHaveBeenCalledExactlyOnceWith({
    kind: 'warning',
    text: expect.stringContaining('the full answer was copied'),
  });
});

it('shows no warning when a Windows write succeeds', async () => {
  const { api, writeText, settled } = commandBridge();
  writeText.mockResolvedValue({ ok: true });
  await actOnAnswer(settled);
  expect(writeText).toHaveBeenCalledOnce();
  expect(api.copy).not.toHaveBeenCalled();
  expect(showToast).not.toHaveBeenCalled();
});
