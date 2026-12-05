/**
 * The content script builds its DOM only through these helpers: `createElement`, attributes and
 * `textContent`, never HTML parsing of data, so text from a page, a run or a command can never
 * become markup inside the extension's UI.
 */

type Attr = string | number | boolean | undefined;
type Child = Node | string | null | undefined | false;
type Listeners = { [E in keyof HTMLElementEventMap]?: (event: HTMLElementEventMap[E]) => void };

export interface Props {
  class?: string;
  attrs?: Record<string, Attr>;
  /** Event listeners, added with `addEventListener`. */
  on?: Listeners;
}

/** An element with its attributes, listeners and children (strings become text nodes). */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (props.class) element.className = props.class;
  for (const [name, value] of Object.entries(props.attrs ?? {})) {
    if (value === undefined || value === false) continue;
    element.setAttribute(name, value === true ? '' : String(value));
  }
  for (const [type, listener] of Object.entries(props.on ?? {})) {
    element.addEventListener(type, listener as EventListener);
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    element.append(child);
  }
  return element;
}

/**
 * Attributes for a Lucide icon at `size` px, decorative (the control around it carries the name).
 * Icons themselves are imported by name where they are used and built with Lucide's
 * `createElement`.
 */
export function iconAttrs(size: number, extra = ''): Record<string, string | number> {
  return { width: size, height: size, 'aria-hidden': 'true', class: `i ${extra}`.trim() };
}

export interface ButtonOptions {
  label?: string;
  icon?: Element | null;
  /**
   * `solid` is the primary action, `outline` a secondary one, `fill` an answer beside or below the
   * primary one (a neutral fill, as controls on glass take), `icon` a square icon button.
   */
  variant?: 'solid' | 'outline' | 'fill' | 'icon';
  /** Names the action for focus restoration after a re-render. */
  act: string;
  ariaLabel?: string;
  disabled?: boolean;
  /**
   * Drawn as disabled but kept in the focus order, and a click does nothing: for an action that
   * runs out under the person's focus (a pager's arrow at its end), where a disabled button would
   * drop focus out of the HUD and its shortcuts with it.
   */
  unavailable?: boolean;
  /**
   * The button's shortcut: `label` follows its name in its tooltip, as the island's tooltips name
   * their keys, and `aria` (in `aria-keyshortcuts` syntax) names it to assistive technology.
   */
  keys?: { label: string; aria: string };
  onClick: () => void;
}

/** A tooltip: the control's name, then its shortcut when it has one. */
export function tooltip(label: string, keys: string | undefined): string {
  return keys ? `${label} ${keys}` : label;
}

/**
 * One glass button (`.gbtn`), the HUD's only button. Its label is its own element (`.gbtn-label`),
 * so a crowded row can show only the icon beside it (`hud/compact.ts`); its shortcut, if any, stays
 * in `data-keys` for the tooltip compaction rewrites.
 */
export function gbtn(options: ButtonOptions): HTMLButtonElement {
  const label = options.ariaLabel ?? (options.variant === 'icon' ? options.label : undefined);
  const keys = options.keys;
  const named = options.variant === 'icon' || keys !== undefined;
  return h(
    'button',
    {
      class: options.variant ? `gbtn ${options.variant}` : 'gbtn',
      attrs: {
        type: 'button',
        'data-act': options.act,
        'data-keys': keys?.label,
        'aria-label': label,
        'aria-keyshortcuts': keys?.aria,
        'aria-disabled': options.unavailable ? 'true' : undefined,
        title: named && options.label ? tooltip(options.label, keys?.label) : undefined,
        disabled: options.disabled,
      },
      on: {
        click: () => {
          if (!options.unavailable) options.onClick();
        },
      },
    },
    options.icon ?? null,
    options.variant === 'icon' || !options.label
      ? null
      : h('span', { class: 'gbtn-label' }, options.label),
  );
}

/**
 * The `data-act` of the control `active` (a layer's focused element) is or is in, such as a link in
 * a reply's body, so a re-render can restore its focus.
 */
export function focusedAct(active: Element | null): string | null {
  return active?.closest<HTMLElement>('[data-act]')?.dataset.act ?? null;
}

/**
 * Focuses the control named `act` inside `container` when there is one. When it is gone or now
 * disabled (Save once sent), a `container` that takes focus (`tabindex`) keeps it instead, so focus
 * and the content's keys stay in the layer rather than falling back to the page.
 */
export function refocus(container: HTMLElement, act: string | null): void {
  if (!act) return;
  const target = container.querySelector<HTMLElement>(`[data-act="${CSS.escape(act)}"]`);
  const usable = target !== null && !(target instanceof HTMLButtonElement && target.disabled);
  if (usable) target.focus({ preventScroll: true });
  else if (container.hasAttribute('tabindex')) container.focus({ preventScroll: true });
}
