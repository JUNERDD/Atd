import type { ReactNode } from 'react';
import {
  AppWindow,
  ArrowUp,
  ChevronDown,
  Ellipsis,
  History,
  Plus,
  Search,
  Settings,
  Shield,
} from 'lucide-react';
import { useCopy } from '../../../i18n/lang';
import { sceneCopy } from './scene-copy';
import './atd.css';

/**
 * Atd's task panel as the app draws it in dark appearance (apps/desktop: `panel-header.tsx`,
 * `composer/`): the glass window with its unified title bar, the body, and the composer. Every
 * size is the app's own in points; the scene scales the whole canvas, never a part of it. The
 * chrome is decoration, hidden from screen readers; what a step says is read where it shows.
 */

/** Atd's symbol, the mark that starts a new chat at the header's left and sits in the menu bar. */
export function AtdMark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="18 18 84 84" aria-hidden="true" focusable="false">
      <path d="M60 60H39A21 21 0 1 1 60 39Z" />
      <path d="M60 60H81A21 21 0 1 1 60 81Z" />
    </svg>
  );
}

/** The window's close, minimize and zoom buttons, which macOS draws on the unified title bar. */
function TrafficLights() {
  return (
    <span className="atd-lights" aria-hidden="true">
      <span data-light="close" />
      <span data-light="minimize" />
      <span data-light="zoom" />
    </span>
  );
}

/** A 28pt glass-ghost header button around its 16pt glyph. */
function HeaderButton({ children }: { children: ReactNode }) {
  return <span className="atd-header__button">{children}</span>;
}

/**
 * The 52pt header: traffic lights, the brand mark, the title, then the view's controls — in a
 * conversation its session menu, Find, Tasks and Settings; on the home screen My apps instead.
 */
function PanelHeader({ title, view }: { title: string; view: 'task' | 'home' }) {
  return (
    <div className="atd-header" aria-hidden="true">
      <TrafficLights />
      <span className="atd-header__brand">
        <AtdMark className="atd-header__mark" />
      </span>
      <span className="atd-header__title">{title}</span>
      <span className="atd-header__controls">
        {view === 'task' ? (
          <>
            <HeaderButton>
              <Ellipsis />
            </HeaderButton>
            <HeaderButton>
              <Search />
            </HeaderButton>
          </>
        ) : (
          <HeaderButton>
            <AppWindow />
          </HeaderButton>
        )}
        <HeaderButton>
          <History />
        </HeaderButton>
        <HeaderButton>
          <Settings />
        </HeaderButton>
      </span>
    </div>
  );
}

/**
 * The composer: the pill with attach, the field and send (disabled while the field is empty), and
 * under it the configuration row with the permission tier and the model. A `draft` shows typed.
 */
export function Composer({ placeholder, draft }: { placeholder: string; draft?: string }) {
  const t = useCopy(sceneCopy);
  return (
    <div className="atd-composer" aria-hidden="true">
      <div className="atd-composer__field">
        <span className="atd-composer__attach">
          <Plus />
        </span>
        <span className="atd-composer__input" data-draft={draft ? '' : undefined}>
          {draft ?? placeholder}
        </span>
        <span className="atd-composer__send" data-enabled={draft ? '' : undefined}>
          <ArrowUp />
        </span>
      </div>
      <div className="atd-composer__config">
        <span className="atd-pill">
          <Shield />
          {t.policy}
        </span>
        <span className="atd-pill">
          {t.model}
          <ChevronDown />
        </span>
      </div>
    </div>
  );
}

/**
 * The panel: its header over a body. `footer` is the composer, which a plugin view covers along
 * with the body; `body` grows to the panel's height and a conversation in it rests on the bottom.
 */
export function AtdPanel({
  title,
  view,
  footer,
  children,
  className,
}: {
  title: string;
  view: 'task' | 'home';
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={className ? `atd atd-panel ${className}` : 'atd atd-panel'} data-view={view}>
      <PanelHeader title={title} view={view} />
      <div className="atd-panel__body">{children}</div>
      {footer}
    </div>
  );
}
