import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Transaction } from '@codemirror/state';
import { WidgetType, type EditorView } from '@codemirror/view';
import { revealQuote } from '../agent/transcript/selection-toolbar/quote-reveal';
import { ChipContent, type ChipLabel } from './chip-content';
import { editImageChip, isEditableImage } from './chip-image-edit';
import { chipName, type Chip } from './draft';
import { FileChipMenu } from './file-chip-menu';

const mounted = new WeakMap<HTMLElement, { root: Root; resize: ResizeObserver }>();

/**
 * The full value a chip's tooltip names: a folder's path, an app's bundle id, or where a file
 * picked from search lives, so two chips of the same file name can be told apart.
 */
function chipDetail(chip: Chip): string | undefined {
  if (chip.kind === 'folder') return chip.path;
  if (chip.kind === 'application') return chip.bundleId;
  if (chip.kind === 'plugin' && chip.name !== chip.pluginId)
    return `${chip.name} (${chip.pluginId})`;
  if (chip.kind === 'file' && chip.location !== undefined)
    return `${chip.location}/${chip.file.name}`;
  return undefined;
}

/**
 * Renders one chip token into its own React root. The root element stays `inline-block` (an
 * `inline-flex` atom makes Chrome's IME repeat the first character typed after it), and `eq`
 * compares ids so rebuilt decorations keep the existing DOM.
 *
 * React renders the root asynchronously, so CodeMirror can measure the cursor beside a chip that
 * is still an empty shell (after a capture, for one). The drawn cursor is measured again only for
 * a document, selection or line-height change, and a chip widening on its line is none of them,
 * so the cursor would stay over the chip: each chip re-applies the selection when its size
 * changes, which redraws the cursor and is not an undo step. Never during an IME composition.
 */
export class ChipWidget extends WidgetType {
  constructor(
    readonly id: string,
    readonly chip: Chip,
  ) {
    super();
  }

  override eq(other: ChipWidget): boolean {
    return other.id === this.id;
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement('span');
    dom.className = 'composer-chip';
    dom.dataset.kind = this.chip.kind;
    // A quote that knows its passage shows it on click, and an image opens the screenshot editor;
    // the click still places the cursor.
    const { chip, id } = this;
    const image = isEditableImage(chip);
    if (chip.kind === 'quote' && chip.source) {
      const source = chip.source;
      dom.dataset.action = 'reveal';
      dom.addEventListener('click', () => revealQuote(source));
    } else if (image) {
      dom.dataset.action = 'edit';
      dom.addEventListener('click', () => void editImageChip(view, id, chip));
    }
    const root = createRoot(dom);
    const label: ChipLabel =
      chip.kind === 'application'
        ? { kind: chip.kind, bundleId: chip.bundleId, name: chip.name }
        : { kind: chip.kind, name: chipName(chip) };
    const content = createElement(ChipContent, { ...label, image, detail: chipDetail(chip) });
    // A file chip offers "Send to <plugin>" when a plugin takes its type (file-chip-menu.tsx).
    root.render(
      chip.kind === 'file'
        ? createElement(FileChipMenu, {
            chipRoot: dom,
            view,
            file: chip.file,
            image,
            content,
          })
        : content,
    );
    let frame = 0;
    let lastWidth = -1;
    let lastHeight = -1;
    const resize = new ResizeObserver((entries) => {
      const box = entries.at(-1)?.contentRect;
      const width = Math.round(box ? box.width : dom.offsetWidth);
      const height = Math.round(box ? box.height : dom.offsetHeight);
      if (width === lastWidth && height === lastHeight) return;
      const wasUnmeasured = lastWidth === -1 && lastHeight === -1;
      lastWidth = width;
      lastHeight = height;
      if ((wasUnmeasured && width === 0 && height === 0) || view.composing) return;
      if (frame) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!dom.isConnected || !view.dom.isConnected || view.composing) return;
        view.dispatch({
          selection: view.state.selection,
          annotations: Transaction.addToHistory.of(false),
        });
      });
    });
    resize.observe(dom);
    mounted.set(dom, { root, resize });
    return dom;
  }

  /** Clicks on a chip place the cursor beside it like on text. */
  override ignoreEvent(): boolean {
    return false;
  }

  override destroy(dom: HTMLElement): void {
    const chip = mounted.get(dom);
    mounted.delete(dom);
    chip?.resize.disconnect();
    // CodeMirror may destroy widgets during a React commit; unmount once it has finished.
    queueMicrotask(() => chip?.root.unmount());
  }
}
