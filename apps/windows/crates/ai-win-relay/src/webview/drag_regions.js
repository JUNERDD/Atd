export default function atdUserAppDragRegions(internal, listen, readStyle) {
  const NO_DRAG = [
    'button',
    'a[href]',
    'input',
    'textarea',
    'select',
    'summary',
    'label',
    '[role="button"]',
    '[role="tab"]',
    '[role="combobox"]',
    '[role="switch"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="menuitem"]',
    '[role="slider"]',
    '[contenteditable]:not([contenteditable="false"])',
    '[data-no-drag]',
  ].join(',');
  const applyNative = Reflect.apply;
  const getRect = Reflect.get(Element.prototype, 'getBoundingClientRect');
  const query = Reflect.get(Document.prototype, 'querySelectorAll');
  const byId = Reflect.get(Document.prototype, 'getElementById');
  const measure = (element) => applyNative(getRect, element, []);
  const frame = window.requestAnimationFrame.bind(window);
  const later = window.setTimeout.bind(window);
  const encode = JSON.stringify;
  const now = performance.now.bind(performance);
  let measured = -Infinity;
  let scheduled = false;
  let lastRects = '';
  const intersect = (a, b) => {
    const x = Math.max(a.x, b.x);
    const y = Math.max(a.y, b.y);
    const width = Math.min(a.x + a.width, b.x + b.width) - x;
    const height = Math.min(a.y + a.height, b.y + b.height) - y;
    return width > 0 && height > 0 ? { x, y, width, height } : null;
  };
  const subtract = (rect, hole) => {
    const cut = intersect(rect, hole);
    if (!cut) return [rect];
    const right = cut.x + cut.width;
    const bottom = cut.y + cut.height;
    return [
      { x: rect.x, y: rect.y, width: rect.width, height: cut.y - rect.y },
      { x: rect.x, y: bottom, width: rect.width, height: rect.y + rect.height - bottom },
      { x: rect.x, y: cut.y, width: cut.x - rect.x, height: cut.height },
      { x: right, y: cut.y, width: rect.x + rect.width - right, height: cut.height },
    ].filter((part) => part.width > 0 && part.height > 0);
  };
  const area = (rect) => rect.width * rect.height;
  const visible = (element, strip) => {
    let region = intersect(strip, measure(element));
    for (let parent = element.parentElement; region && parent; parent = parent.parentElement) {
      const style = readStyle(parent);
      if (style.overflowX !== 'visible' || style.overflowY !== 'visible') {
        region = intersect(region, measure(parent));
      }
    }
    return region;
  };
  const refresh = () => {
    scheduled = false;
    measured = now();
    const width = document.documentElement?.clientWidth ?? 0;
    const strip = { x: 0, y: 0, width, height: 52 };
    const controls = [...applyNative(query, document, [NO_DRAG])];
    const root = applyNative(byId, document, ['root']);
    for (const element of document.body?.children ?? []) {
      if (element === root) continue;
      const { pointerEvents, position } = readStyle(element);
      if (pointerEvents !== 'none' && (position === 'fixed' || position === 'absolute')) {
        controls.push(element);
      }
    }
    const holes = controls.map((element) => visible(element, strip)).filter(Boolean);
    let rects = width > 0 ? [strip] : [];
    // Truncating draggable rectangles can only remove drag area. Bound the intermediate geometry
    // as well so a dense app cannot make title-bar measurement quadratic in the number of holes.
    for (const hole of holes) {
      rects = rects.flatMap((rect) => subtract(rect, hole));
      if (rects.length > 64) rects = rects.sort((a, b) => area(b) - area(a)).slice(0, 64);
    }
    const signature = encode(rects);
    if (signature !== lastRects) {
      lastRects = signature;
      internal('dragRegions', { rects });
    }
  };
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    later(() => frame(refresh), Math.max(0, measured + 100 - now()));
  };
  new MutationObserver(schedule).observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['style', 'class', 'hidden', 'href', 'role', 'open', 'data-no-drag'],
  });
  for (const type of [
    'resize',
    'scroll',
    'load',
    'DOMContentLoaded',
    'transitionend',
    'pageshow',
  ]) {
    listen(type, schedule, { capture: true, passive: true });
  }
  document.fonts?.addEventListener('loadingdone', schedule);
  listen('pagehide', () => internal('dragRegions', { rects: [] }));
  schedule();
}
