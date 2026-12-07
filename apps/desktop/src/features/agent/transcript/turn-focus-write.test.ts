import { beforeEach, expect, it, vi } from 'vitest';
import { installBridge } from '../../../../tests/app-test-bridge';
import type { FocusWriteBridge } from '../../../client/agent/bridge';
import { showToast } from '../../../components/toast-store';
import { changeAppLanguage, initialLanguageReady } from '../../../i18n';
import { writeAtFocus } from './turn-focus-write';

vi.mock('../../../components/toast-store', () => ({ showToast: vi.fn() }));

beforeEach(async () => {
  await initialLanguageReady;
  await changeAppLanguage('en');
});

function focus() {
  const { api } = installBridge();
  const bridge = {
    offer: () => ({ app: 'Editor', replaces: true }),
    onOffer: () => () => {},
    write: vi.fn<FocusWriteBridge['write']>(),
  } satisfies FocusWriteBridge;
  return { api, bridge };
}

it.each(['selection', 'afterSelection', 'cursor'] as const)(
  'writes with mode %s and the current typing settings',
  async (mode) => {
    const { api, bridge } = focus();
    await window.desktop!.settings!.saveCommandTyping(false);
    bridge.write.mockResolvedValue({ ok: true });
    await writeAtFocus(bridge, 'Complete answer', mode, 'Editor');
    expect(bridge.write).toHaveBeenCalledExactlyOnceWith({
      mode,
      text: 'Complete answer',
      typing: false,
      animation: true,
    });
    expect(api.copy).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
  },
);

it.each(['targetGone', 'targetChanged', 'interrupted'] as const)(
  'preserves the entire answer on the clipboard after %s',
  async (reason) => {
    const { api, bridge } = focus();
    bridge.write.mockResolvedValue({ ok: false, reason });
    await writeAtFocus(bridge, 'Complete answer', 'selection', 'Editor');
    expect(api.copy).toHaveBeenCalledExactlyOnceWith('Complete answer');
    expect(showToast).toHaveBeenCalledWith({
      kind: 'warning',
      text: expect.stringContaining('copied'),
    });
  },
);

it('preserves the answer when the native write rejects', async () => {
  const { api, bridge } = focus();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  bridge.write.mockRejectedValue(new Error('Synthetic bridge failure'));
  await writeAtFocus(bridge, 'Complete answer', 'cursor', 'Editor');
  expect(api.copy).toHaveBeenCalledExactlyOnceWith('Complete answer');
  expect(showToast).toHaveBeenCalledWith({ kind: 'warning', text: expect.any(String) });
});

it.each([
  ['en', 'interrupted', 'Some text may already be there'],
  ['zh-CN', 'interrupted', '部分文本可能已写入'],
  ['en', 'targetChanged', 'The field in Editor changed'],
  ['zh-CN', 'targetChanged', 'Editor 的输入框已变化'],
  ['en', 'targetGone', 'The field in Editor is no longer available'],
  ['zh-CN', 'targetGone', '已无法访问 Editor 的输入框'],
  ['en', 'failed', 'could not confirm what was written'],
  ['zh-CN', 'failed', '无法确认已向 Editor 写入哪些文本'],
  ['en', 'notTrusted', 'Windows blocked access to Editor'],
  ['zh-CN', 'notTrusted', 'Windows 阻止了对 Editor 的访问'],
  ['en', 'noSelection', 'No text is selected in Editor'],
  ['zh-CN', 'noSelection', 'Editor 中没有选中文本'],
  ['en', 'secureInput', 'Secure input is on in Editor'],
  ['zh-CN', 'secureInput', 'Editor 正处于安全输入状态'],
  ['en', 'unsupportedSelection', 'Choose a text insertion point in Editor'],
  ['zh-CN', 'unsupportedSelection', '请在 Editor 中选择文本插入位置'],
] as const)('preserves the Windows clipboard after %s %s', async (language, reason, warning) => {
  const { api, bridge } = focus();
  Object.assign(window.desktop!, { platform: 'win32' });
  await changeAppLanguage(language);
  bridge.write.mockResolvedValue({ ok: false, reason });
  await writeAtFocus(bridge, 'Complete answer', 'cursor', 'Editor');
  expect(api.copy).not.toHaveBeenCalled();
  expect(showToast).toHaveBeenCalledWith({
    kind: 'warning',
    text: expect.stringContaining(warning),
  });
});

it('does not overwrite the Windows clipboard when the bridge outcome is unknown', async () => {
  const { api, bridge } = focus();
  Object.assign(window.desktop!, { platform: 'win32' });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  bridge.write.mockRejectedValue(new Error('Synthetic missing reply'));
  await writeAtFocus(bridge, 'Complete answer', 'cursor', 'Editor');
  expect(api.copy).not.toHaveBeenCalled();
  expect(showToast).toHaveBeenCalledWith({
    kind: 'warning',
    text: expect.stringContaining('could not confirm what was written'),
  });
});
