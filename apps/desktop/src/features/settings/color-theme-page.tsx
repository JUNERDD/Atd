import { useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { CircleAlert } from 'lucide-react';
import { BUILTIN_THEME, DEFAULT_PANEL_BACKGROUND } from '@atd/agent-contracts';
import { Card } from '@atd/ui/components/card';
import { Item, ItemContent } from '@atd/ui/components/item';
import { RadioGroup } from '@atd/ui/components/radio-group';
import { Skeleton } from '@atd/ui/components/skeleton';
import type { SettingsSnapshot } from '../../client/settings-contract';
import { LoadingPlaceholder, TextPlaceholder } from '../../components/loading-placeholder';
import { useSystemAppearance } from '../../theme/panel-background/system-appearance';
import { useThemeChoice } from '../../theme/plugin-theme/apply';
import { ColorThemeOptionRow } from './color-theme-option';
import { colorThemeOptions, type ColorThemeOption } from './color-theme-options';
import { SettingsHeading } from './settings-heading';
import { useColorTheme } from './use-color-theme';
import './color-theme.css';

const BUILTIN_OPTION: ColorThemeOption = { value: BUILTIN_THEME, plugin: null, problem: null };

const THEME_PLACEHOLDER_ROWS = [
  { title: 'twoFifths', wideBadge: false },
  { title: 'third', wideBadge: true },
] as const;

/**
 * Plugin theme rows while the theme catalog is still arriving: matches `ColorThemeOptionRow`
 * (radio circle, title + plugin source badge, dual light/dark swatches) inside the same card, with
 * top hairlines so rows divide cleanly below the built-in row without extra wrappers or borders.
 */
function ColorThemeOptionsPlaceholder({ label }: { label: string }) {
  return (
    <LoadingPlaceholder label={label}>
      {THEME_PLACEHOLDER_ROWS.map((row, index) => (
        <Item
          key={index}
          size="sm"
          className="settings-card-row color-theme-option items-start gap-y-2.5 border-t-border"
        >
          <span className="color-theme-radio">
            <Skeleton className="size-4 rounded-full" />
          </span>
          <div className="color-theme-label flex">
            <ItemContent className="gap-1">
              <TextPlaceholder width={row.title} />
              <div className="color-theme-meta">
                <Skeleton
                  className={row.wideBadge ? 'h-5 w-20 rounded-2xl' : 'h-5 w-16 rounded-2xl'}
                />
              </div>
            </ItemContent>
          </div>
          <span className="color-theme-preview">
            <Skeleton className="h-7.5 w-11 rounded-md" />
            <Skeleton className="h-7.5 w-11 rounded-md" />
          </span>
        </Item>
      ))}
    </LoadingPlaceholder>
  );
}

/**
 * General › Color theme, a sub-page of General's history: one radio per theme, the built-in one
 * first, then the plugins' in catalog order. A theme whose text fails the contrast check, or a
 * chosen one the service no longer offers, shows disabled with the reason; a chosen theme that
 * cannot apply stays chosen while the windows show the built-in colors, which the page says.
 * Choosing saves at once, so every window recolors live.
 */
export function ColorThemePage({ snapshot }: { snapshot: SettingsSnapshot | null }) {
  const { t } = useTranslation('settings');
  const { accentColor } = useSystemAppearance();
  const settings = useColorTheme(snapshot);
  const stored = useThemeChoice(snapshot);
  const groups = useRef<HTMLDivElement>(null);
  // The page flows in the window's scroller, so it opens at its top like a section does.
  useLayoutEffect(() => {
    const viewport = groups.current?.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
    if (viewport) viewport.scrollTop = 0;
  }, []);
  const options = colorThemeOptions(
    settings.value,
    snapshot?.pluginThemes ?? null,
    snapshot?.panelBackground ?? DEFAULT_PANEL_BACKGROUND,
    accentColor,
  );
  // The stored choice, not a save in flight, decides what the windows show.
  const fallback =
    stored.kind !== 'builtin' && stored.kind !== 'loading' && stored.kind !== 'applied';
  return (
    <>
      <SettingsHeading
        subpage
        title={t('colorTheme.title')}
        description={t('colorTheme.description')}
        backLabel={t('colorTheme.back')}
      />
      <div ref={groups} className="settings-shortcut-groups">
        <section className="settings-shortcut-group" aria-labelledby="settings-color-theme-group">
          <h3 id="settings-color-theme-group" className="settings-section-title">
            {t('colorTheme.group')}
          </h3>
          <Card size="sm" className="settings-card">
            <RadioGroup
              className="gap-0"
              aria-labelledby="settings-color-theme-group"
              aria-busy={settings.pending || undefined}
              value={settings.value.source}
              disabled={settings.unavailable}
              onValueChange={(source) => void settings.choose(source)}
            >
              {(options ?? [BUILTIN_OPTION]).map((option) => (
                <ColorThemeOptionRow key={option.value} option={option} />
              ))}
            </RadioGroup>
            {options === null && <ColorThemeOptionsPlaceholder label={t('colorTheme.loading')} />}
          </Card>
          {fallback && <p className="settings-field-note">{t('colorTheme.fallback')}</p>}
          <p className="settings-field-note">{t('colorTheme.note')}</p>
          {settings.failed && (
            <p className="settings-inline-error" role="alert">
              <CircleAlert aria-hidden="true" />
              <span>{t('colorTheme.saveFailed')}</span>
            </p>
          )}
        </section>
      </div>
    </>
  );
}
