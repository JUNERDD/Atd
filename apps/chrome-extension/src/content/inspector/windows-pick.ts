import type { PickedElement } from '../../channel/payloads.ts';
import type { PageSelection } from '../../messages/page-selection.ts';
import { clip, collapse, MAX_LABEL, MAX_TEXT } from './describe.ts';

const HTML = 'http://www.w3.org/1999/xhtml';
const SVG = 'http://www.w3.org/2000/svg';
const ICON_TAGS = new Set([
  'svg',
  'g',
  'path',
  'circle',
  'line',
  'rect',
  'polygon',
  'polyline',
  'ellipse',
  'title',
  'desc',
]);
const MAX_SELECTOR = 1_000;
const MAX_DEPTH = 48;
const MAX_NODES = 512;
const MAX_SIBLINGS = 4_096;
const MAX_TEXT_SAMPLE = 4_096;
const TAGS = new Set(
  (
    'html body a abbr article aside b blockquote br button caption cite code dd del details div dl ' +
    'dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img kbd li main mark nav ol p ' +
    'pre q s samp section small span strong sub summary sup table tbody td th thead time tr u ul'
  ).split(' '),
);
const SENSITIVE_ROLES = new Set([
  'checkbox',
  'combobox',
  'listbox',
  'option',
  'radio',
  'searchbox',
  'slider',
  'spinbutton',
  'switch',
  'textbox',
]);
const SENSITIVE_ATTRIBUTES = [
  'aria-autocomplete',
  'aria-valuenow',
  'aria-valuetext',
  'autocomplete',
  'contenteditable',
  'data-private',
  'data-sensitive',
  'data-password',
  'data-credential',
];
const CREDENTIAL_TEXT = [
  /\b(?:pass(?:word|phrase)|(?:api|secret|access)\s+key|(?:auth|access|refresh)\s+token)\s*[:=]\s*\S/i,
  /\bbearer\s+[A-Za-z0-9._~+/-]{8,}/i,
  /\b(?:sk[-_]|gh[pousr]_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]{12,}/,
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

export interface WindowsPick {
  readonly document: Document;
  readonly page: Readonly<PageSelection>;
  readonly node: WeakRef<Element>;
  readonly initial: Readonly<PickedElement>;
}

/** Called only for the inspector's real user pick. */
export function captureWindowsPick(
  element: Element,
  document: Document,
  page: PageSelection | undefined,
): WindowsPick | null {
  if (page === undefined || !eligibleDocument(document, page)) return null;
  const initial = describe(element, document);
  return initial === null
    ? null
    : { document, page: { ...page }, node: new WeakRef(element), initial };
}

export function sameWindowsPickPage(
  pick: WindowsPick,
  document: Document,
  page: PageSelection | undefined,
): boolean {
  return (
    page !== undefined &&
    pick.document === document &&
    pick.page.document === page.document &&
    pick.page.url === page.url &&
    eligibleDocument(document, page)
  );
}

/** Recheck the original object. Its previous selector never resolves a replacement. */
export function readWindowsPick(
  pick: WindowsPick,
  document: Document,
  page: PageSelection | undefined,
): PickedElement | null {
  if (!sameWindowsPickPage(pick, document, page)) return null;
  const element = pick.node.deref();
  if (element === undefined) return null;
  const result = describe(element, document);
  return result?.text === pick.initial.text ? result : null;
}

function eligibleDocument(document: Document, page: PageSelection): boolean {
  if (!URL.canParse(page.url)) return false;
  const url = new URL(page.url);
  return (
    document.defaultView !== null &&
    document.defaultView.top === document.defaultView &&
    document.visibilityState === 'visible' &&
    document.designMode !== 'on' &&
    document.URL === page.url &&
    (url.protocol === 'https:' || url.protocol === 'http:') &&
    url.username === '' &&
    url.password === ''
  );
}

function safeElement(element: Element): boolean {
  if (element.namespaceURI !== HTML || !TAGS.has(element.localName) || sensitive(element))
    return false;
  // Do not boundary-cross to an opaque subtree, including closed roots on standard HTML hosts.
  // A browser unable to answer cannot prove that the element has no such subtree.
  return (
    element.shadowRoot === null &&
    chrome.dom?.openOrClosedShadowRoot?.(element as HTMLElement) === null
  );
}

function sensitive(element: Element): boolean {
  return (
    (element as HTMLElement).isContentEditable ||
    SENSITIVE_ATTRIBUTES.some((name) => element.hasAttribute(name)) ||
    (element.getAttribute('role') ?? '')
      .toLowerCase()
      .split(/\s+/)
      .some((role) => SENSITIVE_ROLES.has(role))
  );
}

function describe(element: Element, document: Document): PickedElement | null {
  if (
    element.ownerDocument !== document ||
    element.getRootNode() !== document ||
    !element.isConnected ||
    element === document.body ||
    element === document.documentElement
  )
    return null;
  try {
    const selector = structuralSelector(element, document);
    if (selector === null || !visible(element)) return null;
    const text = visibleText(element, document);
    if (text === null) return null;
    const role =
      element.localName === 'a' && element.hasAttribute('href')
        ? 'link'
        : element.localName === 'p'
          ? 'paragraph'
          : element.localName;
    const name = clip(text, 80);
    return {
      selector,
      label: clip(name ? `${role} "${name}"` : role, MAX_LABEL),
      text: clip(text, MAX_TEXT),
    };
  } catch {
    return null;
  }
}

function structuralSelector(element: Element, document: Document): string | null {
  const path: string[] = [];
  let siblings = 0;
  for (
    let ancestor: Element | null = element;
    ancestor !== null;
    ancestor = ancestor.parentElement
  ) {
    if (path.length >= MAX_DEPTH || !safeElement(ancestor)) return null;
    const tag = ancestor.localName;
    if (ancestor === document.documentElement) {
      path.push(tag);
      const selector = path.reverse().join(' > ');
      if (selector.length > MAX_SELECTOR) return null;
      const matches = document.querySelectorAll(selector);
      return matches.length === 1 && matches[0] === element ? selector : null;
    }
    let index = 1;
    for (
      let sibling = ancestor.previousElementSibling;
      sibling !== null;
      sibling = sibling.previousElementSibling
    ) {
      if (++siblings > MAX_SIBLINGS) return null;
      if (sibling.localName === tag && sibling.namespaceURI === HTML) index++;
    }
    path.push(`${tag}:nth-of-type(${index})`);
  }
  return null;
}

function visible(element: Element): boolean {
  return (
    element.closest('[hidden], [inert], [aria-hidden="true"]') === null &&
    element.checkVisibility({
      contentVisibilityAuto: true,
      opacityProperty: true,
      visibilityProperty: true,
    })
  );
}

function safeTextNodes(element: Element, document: Document): Text[] | null {
  const view = document.defaultView;
  if (view === null) return null;
  const walker = document.createTreeWalker(
    element,
    view.NodeFilter.SHOW_ELEMENT | view.NodeFilter.SHOW_TEXT,
  );
  const nodes: Text[] = [];
  let visited = 0;
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (++visited > MAX_NODES) return null;
    if (node instanceof view.Element) {
      const inertIcon =
        node.namespaceURI === SVG && ICON_TAGS.has(node.localName) && !sensitive(node);
      if (!inertIcon && !safeElement(node)) return null;
    }
    if (node instanceof view.Text && node.parentElement?.namespaceURI === HTML) nodes.push(node);
  }
  return nodes;
}

function visibleText(element: Element, document: Document): string | null {
  const view = document.defaultView;
  const nodes = safeTextNodes(element, document);
  if (view === null || nodes === null) return null;
  const range = document.createRange();
  const fragments: string[] = [];
  let rawCount = 0;
  for (const node of nodes) {
    const parent = node.parentElement;
    if (parent === null || !visible(parent)) continue;
    if (node.length > MAX_TEXT_SAMPLE) return null;
    range.selectNodeContents(node);
    if (!insideVisibleArea(parent, view, range.getClientRects())) continue;
    rawCount += node.length;
    if (rawCount > MAX_TEXT_SAMPLE) return null;
    fragments.push(node.data);
  }
  const text = collapse(fragments.join(' '));
  const stitched = collapse(fragments.join(''));
  return CREDENTIAL_TEXT.some((pattern) => pattern.test(text) || pattern.test(stitched))
    ? null
    : text;
}

function transparent(color: string): boolean {
  return (
    color === 'transparent' ||
    /^(?:rgba|hsla)\(.*[,/]\s*0(?:\.0+)?%?\)$/.test(color) ||
    /\/\s*0(?:\.0+)?%?\)$/.test(color)
  );
}

function insideVisibleArea(parent: Element, view: Window, rectangles: DOMRectList): boolean {
  if (rectangles.length === 0) return false;
  let left = 0;
  let top = 0;
  let right = view.innerWidth;
  let bottom = view.innerHeight;
  for (let element: Element | null = parent; element !== null; element = element.parentElement) {
    const style = view.getComputedStyle(element);
    if (
      (style.clip && style.clip !== 'auto') ||
      (style.clipPath && style.clipPath !== 'none') ||
      (style.maskImage && style.maskImage !== 'none') ||
      (style.filter && style.filter !== 'none') ||
      (element === parent && (transparent(style.color) || transparent(style.webkitTextFillColor)))
    )
      return false;
    // Overflow on the root scrolling element clips to the viewport (already bounded by
    // 0..innerWidth and 0..innerHeight); its bounding rect shifts by -scrollX/-scrollY while
    // clientWidth/clientHeight remain viewport dimensions.
    if (
      element === element.ownerDocument.documentElement ||
      element === element.ownerDocument.scrollingElement
    )
      continue;
    const clipX = /^(?:auto|scroll|hidden|clip)$/.test(style.overflowX);
    const clipY = /^(?:auto|scroll|hidden|clip)$/.test(style.overflowY);
    if (!clipX && !clipY) continue;
    const outer = element.getBoundingClientRect();
    const contentX = outer.left + element.clientLeft;
    const contentY = outer.top + element.clientTop;
    if (clipX) {
      left = Math.max(left, contentX);
      right = Math.min(right, contentX + element.clientWidth);
    }
    if (clipY) {
      top = Math.max(top, contentY);
      bottom = Math.min(bottom, contentY + element.clientHeight);
    }
  }
  return Array.from(rectangles).every(
    (rect) =>
      rect.width > 0 &&
      rect.height > 0 &&
      rect.left >= left &&
      rect.top >= top &&
      rect.right <= right &&
      rect.bottom <= bottom,
  );
}
