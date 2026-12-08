import assert from 'node:assert/strict';
import test from 'node:test';
import { captureWindowsPick, readWindowsPick } from '../src/content/inspector/windows-pick.ts';
import { FixtureDocument, FixtureElement, FixtureText } from './windows-pick-fixture.ts';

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

test('scrolled root overflow preserves visible picked text and submit-time re-verification', () => {
  for (const [overflowX, overflowY] of [
    ['hidden', 'auto'],
    ['clip', 'auto'],
    ['auto', 'scroll'],
    ['hidden', 'hidden'],
  ] as const) {
    const doc = new FixtureDocument();
    doc.documentElement.overflowX = overflowX;
    doc.documentElement.overflowY = overflowY;
    doc.documentElement.clientWidth = doc.defaultView.innerWidth;
    doc.documentElement.clientHeight = doc.defaultView.innerHeight;
    // Simulate scrollY = 800 (> innerHeight 600) and scrollX = 300 on the root element.
    doc.documentElement.bounds = { left: -300, top: -800 };

    const visibleText = new FixtureText('Visible after scrolling', true, {
      left: 650,
      right: 840,
      top: 250,
      bottom: 270,
      width: 190,
      height: 20,
    });
    const paragraph = doc.el('p', visibleText);
    doc.body.append(paragraph);

    const selected = pick(paragraph);
    assert.ok(selected, `${overflowX}/${overflowY}`);
    assert.equal(selected.initial.text, 'Visible after scrolling');
    assert.equal(selected.initial.label, 'paragraph "Visible after scrolling"');

    // Scrolling further while the element stays inside the viewport still re-verifies cleanly.
    doc.documentElement.bounds = { left: -450, top: -1200 };
    visibleText.rect = { left: 500, right: 690, top: 120, bottom: 140, width: 190, height: 20 };
    assert.equal(read(selected, doc)?.text, 'Visible after scrolling');
  }
});

test('non-root overflow containers, root clipPath, and viewport edges still clip hidden text', () => {
  const doc = new FixtureDocument();
  doc.documentElement.overflowX = 'hidden';
  doc.documentElement.overflowY = 'auto';
  doc.documentElement.bounds = { left: 0, top: -700 };

  const inside = new FixtureText('Inside container', true, {
    left: 20,
    right: 120,
    top: 30,
    bottom: 50,
    width: 100,
    height: 20,
  });
  const clippedByBox = new FixtureText('Clipped by div', true, {
    left: 20,
    right: 120,
    top: 130,
    bottom: 150,
    width: 100,
    height: 20,
  });
  const offViewport = new FixtureText('Below viewport', true, {
    left: 20,
    right: 120,
    top: 620,
    bottom: 640,
    width: 100,
    height: 20,
  });
  const container = doc.el('div', doc.el('span', inside), doc.el('span', clippedByBox));
  container.overflowY = 'hidden';
  container.bounds = { left: 10, top: 20 };
  container.clientWidth = 200;
  container.clientHeight = 90;
  const offNode = doc.el('p', offViewport);
  doc.body.append(container, offNode);

  assert.equal(pick(container)?.initial.text, 'Inside container');
  assert.equal(clippedByBox.reads, 0);
  assert.equal(pick(offNode)?.initial.text, '');
  assert.equal(offViewport.reads, 0);

  doc.documentElement.clipPath = 'inset(50%)';
  assert.equal(pick(container)?.initial.text, '');
});
