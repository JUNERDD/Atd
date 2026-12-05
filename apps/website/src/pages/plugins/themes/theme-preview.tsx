import { CircleAlert } from 'lucide-react';
import type { PluginThemeSummary, ThemeMode } from '../../../content/plugins-schema';
import { useCopy, useLang } from '../../../i18n/lang';
import { AtdPanel, Composer } from '../scene/atd-panel';
import { Wallpaper } from '../scene/mac';
import { sceneCopy } from '../scene/scene-copy';
import { TranscriptStep } from '../scene/transcript';
import 'virtual:atd-plugin-themes.css';
import './themes.css';

/**
 * Theme previews: Atd's task panel, the one the demo scenes draw, painted with a theme and set on
 * the desktop the scenes use, whose picture shows through the panel's glass. Each marks
 * itself `data-theme-preview="<slug>/<theme>"` and `data-theme-mode`; `virtual:atd-plugin-themes.css`
 * gives it that theme's `--tp-*` colors (with Atd's own for any token the theme leaves out), and
 * themes.css hands them to the panel's tokens.
 */

const MODES: readonly ThemeMode[] = ['light', 'dark'];

/**
 * The panel in one theme and appearance: a short conversation with the parts a theme colors (the
 * bubble, rules, a result card, an error, the agent's text) over the composer, a draft typed in it.
 * `plugin` is the title of the plugin the theme comes from, as the transcript names a plugin. `fit`
 * fills the box it is given and keeps the conversation's end, as a card's swatch does.
 */
function MiniPanel({
  theme,
  mode,
  plugin,
  fit = false,
}: {
  theme: PluginThemeSummary;
  mode: ThemeMode;
  plugin: string;
  fit?: boolean;
}) {
  const t = useCopy(sceneCopy).themePanel;
  return (
    <div
      className="theme-preview"
      data-theme-preview={theme.id}
      data-theme-mode={mode}
      data-fit={fit ? '' : undefined}
      aria-hidden="true"
    >
      <div className="theme-preview__desk">
        <Wallpaper className="theme-preview__wallpaper" />
        <AtdPanel
          view="task"
          title={t.title}
          className="theme-preview__panel"
          footer={<Composer placeholder={t.draft} draft={t.draft} />}
        >
          <ol className="atd-transcript">
            <li data-step="user">
              <TranscriptStep step={{ user: t.user }} plugin={plugin} />
            </li>
            <li>
              <TranscriptStep
                step={{ tool: { name: 'edit', input: t.file, output: [t.line] } }}
                plugin={plugin}
              />
            </li>
            <li>
              <p className="atd-tool__row" data-tone="error">
                <CircleAlert className="atd-tool__icon" />
                {t.error}
              </p>
            </li>
            <li>
              <TranscriptStep step={{ agent: t.agent }} plugin={plugin} />
            </li>
          </ol>
        </AtdPanel>
      </div>
    </div>
  );
}

/**
 * Every theme a plugin contributes, each as a pair of panels in light and dark, for the detail
 * page's hero: side by side in a narrow hero, light over dark in a column per theme where the
 * themes fit in a row. The figure's caption names the theme; the panels are its picture.
 */
export function ThemeGallery({
  themes,
  plugin,
  label,
}: {
  themes: readonly PluginThemeSummary[];
  plugin: string;
  label: string;
}) {
  const t = useCopy(sceneCopy);
  const lang = useLang();
  return (
    <div className="theme-gallery display">
      <ul className="theme-gallery__list" aria-label={label} data-reveal-group="">
        {themes.map((theme) => (
          <li key={theme.id} className="theme-gallery__item" data-reveal="rise">
            <figure className="theme-gallery__figure">
              <figcaption className="theme-gallery__name">
                {theme.title[lang]}
                <span className="sr-only">
                  {' '}
                  ({t.modes.light}, {t.modes.dark})
                </span>
              </figcaption>
              <div className="theme-gallery__pair">
                {MODES.map((mode) => (
                  <div key={mode} className="theme-gallery__mode">
                    <MiniPanel theme={theme} mode={mode} plugin={plugin} />
                    <span className="theme-gallery__mode-name legend" aria-hidden="true">
                      {t.modes[mode]}
                    </span>
                  </div>
                ))}
              </div>
            </figure>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A card's preview of a theme plugin: a tile per theme, its light panel over its dark one. */
export function ThemeSwatches({
  themes,
  plugin,
}: {
  themes: readonly PluginThemeSummary[];
  plugin: string;
}) {
  return (
    <div className="theme-swatches" aria-hidden="true">
      {themes.map((theme) => (
        <div key={theme.id} className="theme-swatches__tile">
          {MODES.map((mode) => (
            <MiniPanel key={mode} theme={theme} mode={mode} plugin={plugin} fit />
          ))}
        </div>
      ))}
    </div>
  );
}
