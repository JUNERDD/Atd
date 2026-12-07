// This page receives a presentation for one native window. The only command it can send
// identifies a button from the current presentation. No URL or service credential enters it.
const bridge = window.chrome.webview;
const title = document.querySelector('#title');
const content = document.querySelector('#content');
const body = document.querySelector('#body');
const answer = document.querySelector('#answer');
const groups = document.querySelector('#groups');
const footer = document.querySelector('footer');
const dismiss = document.querySelector('#dismiss');
const reply = document.querySelector('#reply');
const grip = document.querySelector('#grip');
const media = document.querySelector('#media');
grip.addEventListener('pointerdown', (event) => {
  if (event.isTrusted && event.button === 0 && current?.edgeSide)
    bridge.postMessage({ kind: 'edgeDrag', generation });
});
let submitIndex = -1;
let generation = 0;
let identity = '';
let cancelIndex = -1;
let source = '';
let follow = false;
let buttons = [];
let current;

const miniIcons = new Set(['atd', 'new-task', 'screenshot', 'commands', 'activity', 'collapse']);
function miniIcon(name) {
  if (!miniIcons.has(name)) return null;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const shape = document.createElementNS(ns, 'use');
  shape.setAttribute('href', '#glyph-' + name);
  svg.append(shape);
  return svg;
}

function select(event, revision, index) {
  if (event.isTrusted && revision === generation && Number.isSafeInteger(index) && index >= 0) {
    bridge.postMessage(
      index === submitIndex || current?.draftActions?.includes(index)
        ? { generation, index, text: reply.value }
        : { generation, index },
    );
  }
}

reply.addEventListener('pointerdown', (event) => {
  if (event.isTrusted) bridge.postMessage({ generation, focus: true });
});
reply.addEventListener('blur', () => bridge.postMessage({ generation, focus: false }));
reply.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.isComposing) select(event, generation, submitIndex);
});

function edges() {
  const top = content.scrollTop > 1;
  const bottom = content.scrollTop + content.clientHeight < content.scrollHeight - 1;
  content.classList.toggle('fade', top || bottom);
  content.style.setProperty('--top', top ? '12px' : '0px');
  content.style.setProperty('--bottom', bottom ? '12px' : '0px');
}
new ResizeObserver(edges).observe(content);
content.addEventListener('scroll', edges, { passive: true });
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') select(event, generation, cancelIndex);
});

function paint(revision) {
  if (follow) content.scrollTop = content.scrollHeight;
  edges();
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (generation !== revision) return;
      if (current?.media) {
        const node = media.firstElementChild;
        if (node instanceof HTMLImageElement && (!node.complete || !node.naturalWidth)) return;
        if (node instanceof HTMLVideoElement && node.readyState < node.HAVE_CURRENT_DATA) return;
        if (!node) return;
      }
      bridge.postMessage({ painted: revision });
    }),
  );
}

answer.addEventListener('answer-painted', ({ detail }) => {
  if (detail === generation && current?.markdown) paint(generation);
});

function taskRows(data) {
  groups.replaceChildren();
  const indices = new Set();
  for (const group of data.groups ?? []) {
    const heading = document.createElement('h3');
    heading.textContent = group.title;
    groups.append(heading);
    const list = document.createElement('ul');
    for (const row of group.rows) {
      if (!data.buttons[row.index]) continue;
      indices.add(row.index);
      const li = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.onclick = (event) => select(event, data.generation, row.index);
      const name = document.createElement('strong');
      const status = document.createElement('small');
      const detail = document.createElement('span');
      name.textContent = row.title;
      status.textContent = row.status;
      detail.textContent = row.detail;
      button.append(name, status, detail);
      li.append(button);
      list.append(li);
    }
    groups.append(list);
  }
  return indices;
}

// Keep primary actions at full width. Exhaust the smaller secondary spacing before moving
// secondary actions into the overflow menu. Re-measure on a DPI or window size change.
function footerFits() {
  if (footer.scrollWidth > footer.clientWidth) return false;
  const bounds = footer.getBoundingClientRect();
  return buttons.every((button) => {
    const box = button.getBoundingClientRect();
    return box.left >= bounds.left - 0.5 && box.right <= bounds.right + 0.5;
  });
}

function layoutFooter() {
  if (!current) return;
  footer.replaceChildren(...buttons);
  footer.removeAttribute('data-tight');
  if (!current.markdown || footerFits()) return;
  footer.dataset.tight = '';
  if (footerFits()) return;
  const more = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = '•••';
  summary.setAttribute('aria-label', current.language === 'zh-CN' ? '更多操作' : 'More actions');
  const menu = document.createElement('div');
  more.append(summary, menu);
  for (const button of buttons) if (!button.hasAttribute('data-primary')) menu.append(button);
  if (menu.childElementCount) footer.prepend(more);
}
let previousWidth = 0;
new ResizeObserver(() => {
  if (footer.clientWidth !== previousWidth) {
    previousWidth = footer.clientWidth;
    layoutFooter();
  }
}).observe(footer);

function applyAppearance({ dark, opaque, edgeSide }) {
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  document.body.toggleAttribute('data-opaque', Boolean(opaque));
  document.body.dataset.side = edgeSide ?? '';
}

function renderAnswer() {
  if (answer.dataset.ready === 'true') {
    answer.dispatchEvent(
      new CustomEvent('render-answer', {
        detail: { text: source, generation, formatted: current.formatAnswer !== false },
      }),
    );
  } else {
    answer.textContent = source;
    paint(generation);
  }
}

function applyPreferences() {
  const working = current.identity.includes('/working/') || current.working === true;
  document.body.toggleAttribute('data-working-glow', working && current.glow !== false);
}

bridge.addEventListener('message', ({ data }) => {
  if (data.preferences) {
    if (current && data.generation === generation) {
      current.glow = data.preferences.glow === true;
      current.formatAnswer = data.preferences.formatAnswer === true;
      applyPreferences();
      if (current.markdown) renderAnswer();
    }
    return;
  }
  if (data.appearance) {
    const { dark, opaque, edgeSide } = data.appearance;
    if (
      current &&
      data.generation === generation &&
      typeof dark === 'boolean' &&
      typeof opaque === 'boolean'
    ) {
      current.dark = dark;
      current.opaque = opaque;
      if (edgeSide === 'left' || edgeSide === 'right') current.edgeSide = edgeSide;
      applyAppearance(current);
      edges();
    }
    return;
  }
  if (typeof data.chunk === 'string') {
    if (!current?.markdown || data.generation !== generation) return;
    source += data.chunk;
    if (data.end) {
      renderAnswer();
    }
    return;
  }
  const fresh = identity !== data.identity;
  follow =
    !fresh &&
    data.markdown === true &&
    data.append === true &&
    content.scrollTop + content.clientHeight >= content.scrollHeight - 2;
  if (fresh) content.scrollTop = 0;
  identity = data.identity;
  generation = data.generation;
  current = data;
  if (!data.append) source = '';
  cancelIndex = -1;
  submitIndex = data.input?.submit_index ?? -1;
  reply.hidden = !data.input;
  reply.placeholder = data.input?.placeholder ?? '';
  reply.setAttribute('aria-label', reply.placeholder);
  if (fresh) reply.value = '';
  document.body.toggleAttribute('data-edge', Boolean(data.edge));
  document.body.dataset.miniMode = data.miniMode ?? '';
  grip.hidden = !data.edgeSide || !data.edge || data.buttons.length < 2;
  grip.setAttribute('aria-label', data.language === 'zh-CN' ? '拖动迷你面板' : 'Move mini panel');
  if (data.media && ['image', 'video'].includes(data.media.kind)) {
    const tag = data.media.kind === 'image' ? 'img' : 'video';
    let element = media.firstElementChild;
    if (fresh || element?.localName !== tag) {
      element = document.createElement(tag);
      element.src = './media';
      if (tag === 'video') {
        element.controls = true;
        element.preload = 'auto';
        element.disablePictureInPicture = true;
        element.controlsList?.add('nodownload');
      } else element.alt = data.title;
      media.replaceChildren(element);
    }
    const presented = () => {
      if (element === media.firstElementChild && generation === data.generation) paint(generation);
    };
    element.onload = element.onloadeddata = presented;
    element.onerror = () => {
      if (element === media.firstElementChild && generation === data.generation)
        bridge.postMessage({ mediaFailed: generation });
    };
    element.style.width = String(data.media.zoomPercent) + '%';
    media.hidden = false;
  } else {
    media.replaceChildren();
    media.hidden = true;
  }
  document.documentElement.lang = data.language;
  applyAppearance(data);
  applyPreferences();
  document.body.toggleAttribute('data-compact', Boolean(data.compact));
  document.body.toggleAttribute('data-answer', !!data.markdown);
  title.textContent = data.title;
  body.textContent = data.body;
  const review = document.querySelector('#review');
  review.replaceChildren();
  if (data.review?.note) {
    const message = document.createElement('p');
    message.textContent = data.review.note;
    review.append(message);
  }
  if (data.review?.source) {
    const original = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = data.language === 'zh-CN' ? '原文' : 'Original';
    const text = document.createElement('p');
    text.textContent = data.review.source;
    original.append(summary, text);
    review.append(original);
  }
  if (data.review?.changes?.length) {
    const diff = document.createElement('p');
    for (const change of data.review.changes) {
      const tag = change.kind === 'insert' ? 'ins' : change.kind === 'delete' ? 'del' : 'span';
      const span = document.createElement(tag);
      span.textContent = change.text;
      diff.append(span);
    }
    review.append(diff);
  }
  review.hidden = !review.childElementCount;
  answer.hidden = !data.markdown || Boolean(data.review?.changes?.length);
  const grouped = taskRows(data);
  content.hidden = !data.markdown && !data.body && !grouped.size && !data.media;
  buttons = [];
  dismiss.hidden = true;
  data.buttons.forEach(({ label, dismiss: isDismiss, primary }, index) => {
    if (grouped.has(index)) return;
    const button = isDismiss ? dismiss : document.createElement('button');
    button.type = 'button';
    button.hidden = false;
    button.textContent = isDismiss ? '×' : label;
    if (data.miniMode === 'expanded') {
      const icon = miniIcon(data.miniIcons?.[index]);
      if (icon) button.replaceChildren(icon);
      button.title = label;
    }
    button.setAttribute('aria-label', label);
    button.toggleAttribute('data-primary', Boolean(primary));
    button.onclick = (event) => select(event, data.generation, index);
    if (isDismiss) cancelIndex = index;
    else buttons.push(button);
  });
  layoutFooter();
  if (!data.markdown) paint(generation);
});
bridge.postMessage({ ready: true });
