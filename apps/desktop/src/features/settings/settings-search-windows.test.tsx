import { renderHook } from '@testing-library/react';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { afterEach, expect, it, vi } from 'vitest';
import type { PropsWithChildren } from 'react';
import { resources } from '../../i18n';
import zhSettings from '../../i18n/locales/zh-CN/settings.json';
import { platformResources } from '../../i18n/platform-resources';
import { useSettingsSearch } from './use-settings-search';

afterEach(() => vi.unstubAllGlobals());

it.each(['en', 'zh-CN'] as const)(
  'only indexes supported selection-toolbar controls on Windows in %s',
  async (language) => {
    vi.stubGlobal('__atdPlatform', 'win32');
    const i18n = createInstance();
    await i18n.init({
      lng: language,
      fallbackLng: 'en',
      defaultNS: 'settings',
      resources: platformResources({ ...resources, 'zh-CN': { settings: zhSettings } }, 'win32'),
    });
    const wrapper = ({ children }: PropsWithChildren) => (
      <I18nextProvider i18n={i18n}>{children}</I18nextProvider>
    );
    const { result, rerender } = renderHook(({ query }) => useSettingsSearch(query), {
      wrapper,
      initialProps: {
        query: language === 'en' ? 'show status HUD' : zhSettings.selectionToolbar.hud.title,
      },
    });
    expect(result.current.map(({ entry }) => entry.id)).not.toContain('selection-toolbar-hud');
    for (const [name, query] of [
      ['small-icon', i18n.t('selectionToolbar.smallIcon.title')],
      ['position', i18n.t('selectionToolbar.position.title')],
      ['apps', i18n.t('selectionToolbar.excluded.title')],
    ] as const) {
      rerender({ query });
      expect(result.current.map(({ entry }) => entry.id)).not.toContain(
        `selection-toolbar-${name}`,
      );
    }
    const key = 'search.keywords.selectionToolbarActivation';
    for (const t of [i18n.t, i18n.getFixedT('en')]) {
      expect(t(key)).toMatch(/ctrl/i);
      expect(t(key)).not.toMatch(/option|command|press twice|连按|两次/i);
    }
    rerender({ query: 'Ctrl' });
    expect(result.current.map(({ entry }) => entry.anchor)).toContain(
      'settings-selection-toolbar-activation',
    );
  },
);

it('continues to find the HUD in the macOS settings search', () => {
  const { result } = renderHook(() => useSettingsSearch('Show status HUD'));
  expect(result.current.map(({ entry }) => entry.anchor)).toContain(
    'settings-selection-toolbar-hud',
  );
});
