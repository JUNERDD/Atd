import assert from 'node:assert/strict';

export const HTML = 'http://www.w3.org/1999/xhtml';
export type FixtureNode = FixtureElement | FixtureText;

export interface FixtureRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

export class FixtureText {
  parentElement: FixtureElement | null = null;
  reads = 0;

  private readonly text: string;
  readonly rendered: boolean;
  rect: FixtureRect;

  constructor(
    text: string,
    rendered = true,
    rect: FixtureRect = { left: 1, right: 30, top: 1, bottom: 20, width: 29, height: 19 },
  ) {
    this.text = text;
    this.rendered = rendered;
    this.rect = rect;
  }

  get length(): number {
    return this.text.length;
  }

  get data(): string {
    this.reads++;
    return this.text;
  }
}

export class FixtureElement {
  parentElement: FixtureElement | null = null;
  children: FixtureNode[] = [];
  attributes = new Map<string, string>();
  namespaceURI = HTML;
  shadowRoot: object | null = null;
  closedShadow = false;
  isContentEditable = false;
  shown = true;
  clipPath = 'none';
  overflowX = 'visible';
  overflowY = 'visible';
  clientLeft = 0;
  clientTop = 0;
  clientWidth = 900;
  clientHeight = 600;
  bounds: { left: number; top: number } = { left: 0, top: 0 };

  readonly ownerDocument: FixtureDocument;
  readonly localName: string;

  constructor(ownerDocument: FixtureDocument, localName: string, ...children: FixtureNode[]) {
    this.ownerDocument = ownerDocument;
    this.localName = localName;
    this.append(...children);
  }

  append(...children: FixtureNode[]): void {
    for (const child of children) {
      if (child.parentElement) {
        child.parentElement.children = child.parentElement.children.filter(
          (existing) => existing !== child,
        );
      }
      child.parentElement = this;
    }
    this.children.push(...children);
  }

  clear(): void {
    for (const child of this.children) child.parentElement = null;
    this.children = [];
  }

  get previousElementSibling(): FixtureElement | null {
    const siblings = this.parentElement?.children ?? [];
    return (
      siblings
        .slice(0, siblings.indexOf(this))
        .filter((node) => node instanceof FixtureElement)
        .at(-1) ?? null
    );
  }

  get isConnected(): boolean {
    return this.getRootNode() === this.ownerDocument;
  }

  getRootNode(): FixtureDocument | FixtureElement {
    if (this.parentElement) return this.parentElement.getRootNode();
    return this === this.ownerDocument.documentElement ? this.ownerDocument : this;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  getBoundingClientRect(): { left: number; top: number } {
    return this.bounds;
  }

  closest(): FixtureElement | null {
    if (
      this.hasAttribute('hidden') ||
      this.hasAttribute('inert') ||
      this.getAttribute('aria-hidden') === 'true'
    )
      return this;
    return this.parentElement?.closest() ?? null;
  }

  checkVisibility(): boolean {
    return this.shown && (this.parentElement?.checkVisibility() ?? true);
  }
}

export class FixtureDocument {
  readonly body = this.el('body');
  readonly documentElement = this.el('html', this.body);
  scrollingElement: FixtureElement | null = this.documentElement;
  readonly visibilityState = 'visible';
  readonly designMode = 'off';
  readonly defaultView = {
    top: null as unknown,
    NodeFilter: { SHOW_ELEMENT: 1, SHOW_TEXT: 4 },
    Element: FixtureElement,
    Text: FixtureText,
    getComputedStyle: (node: FixtureElement) => ({
      color: 'rgb(0, 0, 0)',
      clipPath: node.clipPath,
      overflowX: node.overflowX,
      overflowY: node.overflowY,
    }),
    innerWidth: 900,
    innerHeight: 600,
  };
  URL = 'https://document.fixture.invalid/ordinary';

  constructor() {
    this.defaultView.top = this.defaultView;
  }

  el(tag: string, ...children: FixtureNode[]): FixtureElement {
    return new FixtureElement(this, tag, ...children);
  }

  createTreeWalker(element: FixtureElement) {
    function* walk(root: FixtureElement): Generator<FixtureNode> {
      for (const child of root.children) {
        yield child;
        if (child instanceof FixtureElement) yield* walk(child);
      }
    }
    const nodes = walk(element);
    return { nextNode: () => nodes.next().value ?? null };
  }

  createRange() {
    let selected: FixtureText;
    return {
      selectNodeContents: (node: FixtureText) => (selected = node),
      getClientRects: () => (selected.rendered ? [selected.rect] : []),
    };
  }

  querySelectorAll(selector: string): FixtureElement[] {
    const [root, ...steps] = selector.split(' > ');
    assert.equal(root, 'html');
    let parent = this.documentElement;
    for (const step of steps) {
      const parts = /^([a-z][a-z0-9]*):nth-of-type\(([1-9][0-9]*)\)$/.exec(step);
      assert.ok(parts, 'only structural native tags may be encoded');
      const child = parent.children.filter(
        (item) =>
          item instanceof FixtureElement &&
          item.localName === parts[1] &&
          item.namespaceURI === HTML,
      )[Number(parts[2]) - 1];
      if (!(child instanceof FixtureElement)) return [];
      parent = child;
    }
    return [parent];
  }
}
