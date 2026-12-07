import { resolveLabels, type CardMessage, type MiniIconName } from './contract.ts';

const MINI_ICONS: ReadonlySet<MiniIconName> = new Set([
  'atd',
  'new-task',
  'screenshot',
  'commands',
  'activity',
  'collapse',
]);

function createMiniIcon(name: MiniIconName | undefined): SVGSVGElement | null {
  if (!name || !MINI_ICONS.has(name)) return null;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const shape = document.createElementNS(ns, 'use');
  shape.setAttribute('href', `#glyph-${name}`);
  svg.append(shape);
  return svg;
}

export interface RenderedFooterButtons {
  readonly buttons: HTMLButtonElement[];
  readonly cancelIndex: number;
}

export function renderFooterButtons(
  card: CardMessage,
  dismissButton: HTMLButtonElement,
  groupedIndices: ReadonlySet<number>,
  onSelect: (event: Event, revision: number, index: number) => void,
): RenderedFooterButtons {
  const buttons: HTMLButtonElement[] = [];
  let cancelIndex = -1;
  dismissButton.hidden = true;

  card.buttons.forEach(({ label, dismiss: isDismiss, primary }, index) => {
    if (groupedIndices.has(index)) return;
    const button = isDismiss ? dismissButton : document.createElement('button');
    button.type = 'button';
    button.hidden = false;
    button.textContent = isDismiss ? '×' : label;
    if (card.miniMode === 'expanded') {
      const icon = createMiniIcon(card.miniIcons?.[index]);
      if (icon) button.replaceChildren(icon);
      button.title = label;
    }
    button.setAttribute('aria-label', label);
    button.toggleAttribute('data-primary', Boolean(primary));
    button.onclick = (event) => onSelect(event, card.generation, index);
    if (isDismiss) cancelIndex = index;
    else buttons.push(button);
  });

  return { buttons, cancelIndex };
}

function footerFits(footer: HTMLElement, buttons: readonly HTMLButtonElement[]): boolean {
  if (footer.scrollWidth > footer.clientWidth) return false;
  const bounds = footer.getBoundingClientRect();
  return buttons.every((button) => {
    const box = button.getBoundingClientRect();
    return box.left >= bounds.left - 0.5 && box.right <= bounds.right + 0.5;
  });
}

// Keep primary actions at full width. Exhaust the smaller secondary spacing before moving
// secondary actions into the overflow menu. Re-measure on a DPI or window size change.
export function layoutFooter(
  footer: HTMLElement,
  card: CardMessage | undefined,
  buttons: readonly HTMLButtonElement[],
): void {
  if (!card) return;
  footer.replaceChildren(...buttons);
  footer.removeAttribute('data-tight');
  if (!card.markdown || footerFits(footer, buttons)) return;
  footer.dataset.tight = '';
  if (footerFits(footer, buttons)) return;

  const more = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = '•••';
  summary.setAttribute('aria-label', resolveLabels(card.labels).moreActions);
  const menu = document.createElement('div');
  more.append(summary, menu);
  for (const button of buttons) {
    if (!button.hasAttribute('data-primary')) menu.append(button);
  }
  if (menu.childElementCount) footer.prepend(more);
}
