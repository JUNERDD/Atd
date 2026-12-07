import { resolveLabels, type CardMessage } from './contract.ts';

interface VideoWithControlsList extends HTMLVideoElement {
  readonly controlsList?: DOMTokenList;
}

export function renderTaskRows(
  groupsEl: HTMLElement,
  card: CardMessage,
  onSelect: (event: Event, revision: number, index: number) => void,
): Set<number> {
  groupsEl.replaceChildren();
  const indices = new Set<number>();
  for (const group of card.groups ?? []) {
    const heading = document.createElement('h3');
    heading.textContent = group.title;
    groupsEl.append(heading);
    const list = document.createElement('ul');
    for (const row of group.rows) {
      if (!card.buttons[row.index]) continue;
      indices.add(row.index);
      const li = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.onclick = (event) => onSelect(event, card.generation, row.index);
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
    groupsEl.append(list);
  }
  return indices;
}

export function renderReview(reviewEl: HTMLElement, card: CardMessage): void {
  reviewEl.replaceChildren();
  const review = card.review;
  if (review?.note) {
    const message = document.createElement('p');
    message.textContent = review.note;
    reviewEl.append(message);
  }
  if (review?.source) {
    const original = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = resolveLabels(card.labels).original;
    const text = document.createElement('p');
    text.textContent = review.source;
    original.append(summary, text);
    reviewEl.append(original);
  }
  if (review?.changes?.length) {
    const diff = document.createElement('p');
    for (const change of review.changes) {
      const tag = change.kind === 'insert' ? 'ins' : change.kind === 'delete' ? 'del' : 'span';
      const span = document.createElement(tag);
      span.textContent = change.text;
      diff.append(span);
    }
    reviewEl.append(diff);
  }
  reviewEl.hidden = !reviewEl.childElementCount;
}

export interface MediaCallbacks {
  readonly isCurrentGeneration: (revision: number) => boolean;
  readonly onReady: (revision: number) => void;
  readonly onFailed: (revision: number) => void;
}

export function renderMedia(
  mediaEl: HTMLElement,
  card: CardMessage,
  fresh: boolean,
  callbacks: MediaCallbacks,
): void {
  const spec = card.media;
  if (!spec || (spec.kind !== 'image' && spec.kind !== 'video')) {
    mediaEl.replaceChildren();
    mediaEl.hidden = true;
    return;
  }

  const tag = spec.kind === 'image' ? 'img' : 'video';
  const existing = mediaEl.firstElementChild;
  let element: HTMLImageElement | HTMLVideoElement;

  if (!fresh && tag === 'img' && existing instanceof HTMLImageElement) {
    element = existing;
  } else if (!fresh && tag === 'video' && existing instanceof HTMLVideoElement) {
    element = existing;
  } else if (tag === 'video') {
    const video: VideoWithControlsList = document.createElement('video');
    video.src = './media';
    video.controls = true;
    video.preload = 'auto';
    video.disablePictureInPicture = true;
    video.controlsList?.add('nodownload');
    mediaEl.replaceChildren(video);
    element = video;
  } else {
    const img = document.createElement('img');
    img.src = './media';
    img.alt = card.title;
    mediaEl.replaceChildren(img);
    element = img;
  }

  const presented = (): void => {
    if (element === mediaEl.firstElementChild && callbacks.isCurrentGeneration(card.generation)) {
      callbacks.onReady(card.generation);
    }
  };
  const failed = (): void => {
    if (element === mediaEl.firstElementChild && callbacks.isCurrentGeneration(card.generation)) {
      callbacks.onFailed(card.generation);
    }
  };

  if (element instanceof HTMLImageElement) {
    element.onload = presented;
  } else {
    element.onloadeddata = presented;
  }
  element.onerror = failed;
  element.style.width = `${spec.zoomPercent}%`;
  mediaEl.hidden = false;
}

export function isMediaReady(mediaEl: HTMLElement): boolean {
  const node = mediaEl.firstElementChild;
  if (!node) return false;
  if (node instanceof HTMLImageElement) return node.complete && node.naturalWidth > 0;
  if (node instanceof HTMLVideoElement) return node.readyState >= node.HAVE_CURRENT_DATA;
  return true;
}
