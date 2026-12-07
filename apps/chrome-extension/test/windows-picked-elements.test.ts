import assert from 'node:assert/strict';
import test from 'node:test';
import { captureWindowsPick, readWindowsPick } from '../src/content/inspector/windows-pick.ts';

const HTML = 'http://www.w3.org/1999/xhtml';
type FixtureNode = FixtureElement | FixtureText;

class FixtureText {
  parentElement: FixtureElement | null = null;
  reads = 0;

  private readonly text: string;
  readonly rendered: boolean;

  constructor(text: string, rendered = true) {
    this.text = text;
    this.rendered = rendered;
  }

  get length(): number {
    return this.text.length;
  }

  get data(): string {
    this.reads++;
    return this.text;
  }
}

class FixtureElement {
  parentElement: FixtureElement | null = null;
  children: FixtureNode[] = [];
  attributes = new Map<string, string>();
  namespaceURI = HTML;
  shadowRoot: object | null = null;
  closedShadow = false;
  isContentEditable = false;
  shown = true;
  clipPath = 'none';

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

class FixtureDocument {
  readonly body = this.el('body');
  readonly documentElement = this.el('html', this.body);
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
      getClientRects: () =>
        selected.rendered
          ? [{ left: 1, right: 30, top: 1, bottom: 20, width: 29, height: 19 }]
          : [],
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

Object.defineProperty(globalThis, 'chrome', {
  configurable: true,
  value: {
    dom: {
      openOrClosedShadowRoot: (element: FixtureElement) =>
        element.shadowRoot ?? (element.closedShadow ? {} : null),
    },
  },
});

function page(document: FixtureDocument, revision = 'doc-a') {
  return { document: revision, url: document.URL };
}

function pick(node: FixtureElement, document = node.ownerDocument) {
  return captureWindowsPick(
    node as unknown as Element,
    document as unknown as Document,
    page(document),
  );
}

function read(
  selection: NonNullable<ReturnType<typeof pick>>,
  document: FixtureDocument,
  revision = 'doc-a',
) {
  return readWindowsPick(selection, document as unknown as Document, page(document, revision));
}

test('real display text supplies labels while page attributes never enter the payload', () => {
  const doc = new FixtureDocument();
  const hidden = new FixtureText('hidden field marker');
  const masked = doc.el('span', hidden);
  masked.attributes.set('hidden', '');
  const cropped = new FixtureText('non-rendered field marker', false);
  const button = doc.el('button', doc.el('span', new FixtureText('Save draft')), masked, cropped);
  for (const key of ['id', 'data-testid', 'aria-label', 'aria-labelledby', 'value', 'title'])
    button.attributes.set(key, `attribute-marker-${key}`);
  const paragraph = doc.el('p', new FixtureText('An ordinary paragraph.'));
  doc.body.append(doc.el('main', button, paragraph));

  const selected = pick(button);
  assert.ok(selected);
  const sent = read(selected, doc);
  assert.deepEqual(sent, {
    selector: 'html > body:nth-of-type(1) > main:nth-of-type(1) > button:nth-of-type(1)',
    label: 'button "Save draft"',
    text: 'Save draft',
  });
  assert.equal(pick(paragraph)?.initial.text, 'An ordinary paragraph.');
  assert.equal(hidden.reads + cropped.reads, 0);
});

test('a clipped span and an SVG icon title are never read as display text', () => {
  const doc = new FixtureDocument();
  const clipped = new FixtureText('CSS-clipped marker');
  const clippedNode = doc.el('span', clipped);
  clippedNode.clipPath = 'inset(50%)';
  const title = new FixtureText('Icon title marker');
  const svgTitle = doc.el('title', title);
  const icon = doc.el('svg', svgTitle);
  icon.namespaceURI = svgTitle.namespaceURI = 'http://www.w3.org/2000/svg';
  const button = doc.el('button', icon, new FixtureText('Open'), clippedNode);
  doc.body.append(button);
  assert.equal(pick(button)?.initial.text, 'Open');
  assert.equal(title.reads + clipped.reads, 0);
});

test('a replaced element is never resolved from its old path, even with identical text', () => {
  const doc = new FixtureDocument();
  const original = doc.el('button', new FixtureText('Keep'));
  doc.body.append(original);
  const selected = pick(original);
  assert.ok(selected);
  doc.body.clear();
  doc.body.append(doc.el('button', new FixtureText('Keep')));
  assert.equal(read(selected, doc), null);
});

test('the same still-safe node can move while document revision and URL stay bound', () => {
  const doc = new FixtureDocument();
  const picked = doc.el('p', new FixtureText('Selected paragraph'));
  const left = doc.el('section', picked);
  const right = doc.el('section');
  doc.body.append(left, right);
  const selected = pick(picked);
  assert.ok(selected);
  right.append(picked);
  assert.match(read(selected, doc)?.selector ?? '', /section:nth-of-type\(2\)/);
  assert.equal(read(selected, doc, 'doc-b'), null);
  assert.equal(read(selected, new FixtureDocument()), null);
  doc.URL += '?different-route';
  assert.equal(read(selected, doc), null);
});

test('forming, editing, hidden and opaque shadow surfaces are rejected without reading text nodes', () => {
  for (const unsafe of [
    (doc: FixtureDocument) => doc.el('input'),
    (doc: FixtureDocument) => doc.el('textarea'),
    (doc: FixtureDocument) => doc.el('form'),
    (doc: FixtureDocument) => {
      const editor = doc.el('div');
      editor.attributes.set('contenteditable', 'plaintext-only');
      return editor;
    },
    (doc: FixtureDocument) => {
      const host = doc.el('div');
      host.closedShadow = true;
      return host;
    },
    (doc: FixtureDocument) => {
      const host = doc.el('div');
      host.shadowRoot = {};
      return host;
    },
  ]) {
    const doc = new FixtureDocument();
    const text = new FixtureText('Visible before the nested control');
    const container = doc.el('article', text, unsafe(doc));
    doc.body.append(container);
    assert.equal(pick(container), null);
    assert.equal(text.reads, 0);
  }
});

test('a once-safe pick is withheld when sensitivity, visible text, or visibility changes', () => {
  for (const change of [
    (node: FixtureElement) => node.attributes.set('role', 'textbox'),
    (node: FixtureElement) => node.attributes.set('data-sensitive', ''),
    (node: FixtureElement) => node.attributes.set('hidden', ''),
    (node: FixtureElement) => {
      node.clear();
      node.append(new FixtureText('Different visible content'));
    },
    (node: FixtureElement) => (node.closedShadow = true),
    (node: FixtureElement) => node.append(node.ownerDocument.el('textarea')),
  ]) {
    const doc = new FixtureDocument();
    const node = doc.el('p', new FixtureText('Original public content'));
    doc.body.append(node);
    const selected = pick(node);
    assert.ok(selected);
    change(node);
    assert.equal(read(selected, doc), null);
  }
});

test('credential-shaped visible text is refused even when split by markup', () => {
  const doc = new FixtureDocument();
  const node = doc.el('p', new FixtureText('pass'), doc.el('b', new FixtureText('word: marker')));
  doc.body.append(node);
  assert.equal(pick(node), null);
});
