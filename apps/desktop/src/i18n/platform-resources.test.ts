import { describe, expect, it, vi } from 'vitest';
import { platformResources } from './platform-resources';

const load = import.meta.glob(
  './locales/{en,zh-CN}/{common,panel,tasks,commands,settings,providers,addons,apps,onboarding}.json',
  {
    eager: true,
    import: 'default',
  },
) as Record<string, object>;

function strings(bundle: object, prefix = ''): Record<string, string> {
  return Object.fromEntries(
    Object.entries(bundle).flatMap(([key, value]) => {
      const path = prefix + key;
      return typeof value === 'string'
        ? [[path, value]]
        : Object.entries(strings(value as object, path + '.'));
    }),
  );
}

function variables(value: string) {
  return [...value.matchAll(/{{\s*([\w.]+)\s*(?:,[^}]+)?}}/g)]
    .map((match) => match[1])
    .sort((left, right) => (left ?? '').localeCompare(right ?? ''));
}

describe('Windows platform locale bundles', () => {
  it.each(Object.keys(load).filter((path) => path.includes('/en/')))(
    '%s pairs every key and interpolation across both languages',
    (path) => {
      const english = strings(load[path]!);
      const chinese = strings(load[path.replace('/en/', '/zh-CN/')]!);
      const order = (left: string, right: string) => left.localeCompare(right);
      expect(Object.keys(english).sort(order)).toEqual(Object.keys(chinese).sort(order));
      for (const [key, value] of Object.entries(english)) {
        expect(variables(value), key).toEqual(variables(chinese[key]!));
        if (key.endsWith('_win32')) {
          expect(variables(value), key).toEqual(variables(english[key.slice(0, -6)]!));
        }
      }
    },
  );

  it('selects Windows variants, preserves the original bundle, and falls back to the shared copy', () => {
    const bundle = { shell: { label: 'macOS', label_win32: 'Windows', hint: 'Shortcuts' } };
    expect(platformResources(bundle, 'win32').shell).toMatchObject({
      label: 'Windows',
      hint: 'Shortcuts',
    });
    expect(platformResources(bundle, 'darwin')).toBe(bundle);
    expect(bundle.shell.label).toBe('macOS');
  });

  it('applies the injected platform before i18next initializes and when switching language', async () => {
    vi.stubGlobal('__atdPlatform', 'win32');
    vi.resetModules();
    try {
      const { default: i18n, changeAppLanguage, initialLanguageReady } = await import('./index');
      await initialLanguageReady;
      expect(i18n.t('common:hostRequired')).toContain('Windows');
      await changeAppLanguage('zh-CN');
      expect(i18n.t('tasks:files.showInFinder', { name: 'Report' })).toBe(
        '在文件资源管理器中显示 Report',
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
