import { ArrowLeft, ChevronRight, Search } from 'lucide-react';
import type { PluginDemoStep } from '../../../content/plugins-market-schema';
import { useCopy } from '../../../i18n/lang';
import { sceneCopy } from './scene-copy';
import './plugin-view.css';

/**
 * A plugin's view as Atd draws it (apps/desktop: `plugins/host-view/`): a command list with its
 * search field over titled sections of rows, each row the plugin's glyph, a title and subtitle,
 * and its accessory text; the first row is the selected one, as the list opens. In the panel the
 * view sits under a header with Back and the breadcrumb "Plugin › View".
 */

type List = Extract<PluginDemoStep, { list: unknown }>['list'];

/** The first letter of a name, as a person reads it, on the plugin's translucent tile. */
function Glyph({ name }: { name: string }) {
  const first = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(name)][0];
  return (
    <span className="atd-glyph" aria-hidden="true">
      {first?.segment.toLocaleUpperCase() ?? ''}
    </span>
  );
}

/** The search field at the top of a view. */
export function ViewSearch() {
  const t = useCopy(sceneCopy);
  return (
    <div className="atd-view__search" aria-hidden="true">
      <span className="atd-view__field">
        <Search />
        {t.search}
      </span>
    </div>
  );
}

/**
 * One section of a view: its heading and rows. `selected` marks its first row as the list's
 * current one; `plugin` names the plugin whose initial each row's glyph shows.
 */
export function ViewSection({
  list,
  plugin,
  selected,
}: {
  list: List;
  plugin: string;
  selected: boolean;
}) {
  return (
    <div className="atd-view__section">
      <p className="atd-view__heading">{list.title}</p>
      <ul className="atd-view__rows">
        {list.rows.map((row, index) => (
          <li
            key={index}
            className="atd-view__row"
            data-selected={selected && index === 0 ? '' : undefined}
          >
            <Glyph name={plugin} />
            <span className="atd-view__text">
              <span className="atd-view__title">{row.title}</span>
              {row.meta ? <span className="atd-view__meta">{row.meta}</span> : null}
            </span>
            {row.action ? <span className="atd-view__accessory">{row.action}</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The header a view opens under in the panel: Back, then the plugin and the view's title. */
export function ViewHeader({ plugin, title }: { plugin: string; title: string }) {
  return (
    <div className="atd-view__header" aria-hidden="true">
      <span className="atd-view__back">
        <ArrowLeft />
      </span>
      <span className="atd-view__crumbs">
        <span className="atd-view__parent">{plugin}</span>
        <ChevronRight className="atd-view__separator" />
        <span className="atd-view__current">{title}</span>
      </span>
    </div>
  );
}

/**
 * A command in the home screen's launch row: an outline pill with the plugin's glyph and the
 * command's title. `open` shows its tooltip: the hint and the plugin it comes from.
 */
export function LaunchPill({
  command,
  plugin,
  open,
}: {
  command: Extract<PluginDemoStep, { command: unknown }>['command'];
  plugin: string;
  open: boolean;
}) {
  const t = useCopy(sceneCopy);
  return (
    <span className="atd-launch">
      <span className="sr-only">{t.command}: </span>
      <span className="atd-launch__pill">
        <Glyph name={plugin} />
        {command.title}
      </span>
      {open ? (
        <>
          <span className="atd-tooltip" role="presentation">
            {command.hint ? <span className="atd-tooltip__text">{command.hint}</span> : null}
            <span className="atd-tooltip__source" aria-hidden="true">
              {t.from(plugin)}
            </span>
          </span>
          <span className="atd-tooltip__arrow" aria-hidden="true" />
        </>
      ) : null}
    </span>
  );
}
