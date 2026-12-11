import { Type } from 'typebox';
import type { AtdDetailPresentation, AtdLocales } from '../model/atd.js';
import {
  DETAIL_MAX_IMAGE_BYTES,
  DETAIL_MAX_IMAGES_PER_GALLERY,
  DETAIL_MAX_SECTIONS,
  DETAIL_MAX_TOTAL_IMAGE_BYTES,
  DetailGalleryFields,
  DetailImageFields,
  DetailTextSectionSchema,
  type DetailImage,
  type DetailPresentation,
} from '../model/detail-presentation.js';
import { RelPathSchema } from '../model/primitives.js';
import { PathEscapeError } from '../ports.js';
import { localeKey } from './atd-locales.js';
import { bundleFile, MANIFEST, type AtdState } from './atd-state.js';
import { readClosed } from './closed.js';
import { report, reportEscape } from './context.js';

const closed = { additionalProperties: false } as const;
const RawImageSchema = Type.Object({ ...DetailImageFields, file: RelPathSchema }, closed);
const RawSectionSchema = Type.Union([
  DetailTextSectionSchema,
  Type.Object(
    {
      ...DetailGalleryFields,
      images: Type.Array(RawImageSchema, { minItems: 1, maxItems: DETAIL_MAX_IMAGES_PER_GALLERY }),
    },
    closed,
  ),
]);
const location = 'best.atd.contributes.detail';

// Available in browsers and supported Node versions, including when compiling without DOM types.
declare function btoa(data: string): string;

function pngSize(bytes: Uint8Array) {
  if (bytes.length < 33) return null;
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    header.getUint32(0) !== 0x89504e47 ||
    header.getUint32(4) !== 0x0d0a1a0a ||
    header.getUint32(8) !== 13 ||
    header.getUint32(12) !== 0x49484452
  ) {
    return null;
  }
  const width = header.getUint32(16);
  const height = header.getUint32(20);
  return width > 0 && width <= 2400 && height > 0 && height <= 1800 ? { width, height } : null;
}

function encodePng(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

async function readImage(state: AtdState, raw: string, at: string, limit: number) {
  const path = await bundleFile(state, raw, at);
  if (path === null) return null;
  try {
    const bytes = await state.ctx.fs.readBytes?.(path, limit);
    const size = bytes ? pngSize(bytes) : null;
    if (bytes && size && bytes.length <= limit) {
      return { ...size, png: encodePng(bytes), bytes: bytes.length };
    }
  } catch (error) {
    if (error instanceof PathEscapeError) {
      reportEscape(state.ctx, path);
      return null;
    }
  }
  report(
    state.ctx,
    'warning',
    'invalid-component',
    `${at}: "${path}" must be a readable PNG at most 2400 × 1800 pixels and ${limit} bytes; skipped.`,
    { path: MANIFEST },
  );
  return null;
}

export async function loadDetailSections(
  state: AtdState,
  raw: unknown,
): Promise<DetailPresentation> {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > DETAIL_MAX_SECTIONS) {
    report(
      state.ctx,
      'warning',
      'invalid-component',
      `${location} must contain at most ${DETAIL_MAX_SECTIONS} sections; ignored.`,
      { path: MANIFEST },
    );
    return [];
  }
  const sections: DetailPresentation = [];
  let remaining = DETAIL_MAX_TOTAL_IMAGE_BYTES;
  for (const [index, value] of raw.entries()) {
    const at = `${location}[${index}]`;
    const section = readClosed(state.ctx, RawSectionSchema, value, at, MANIFEST);
    if (!section) continue;
    if (section.kind === 'text') {
      sections.push(section);
      continue;
    }
    const { images, ...copy } = section;
    const loaded: DetailImage[] = [];
    for (const [imageIndex, { file, ...imageCopy }] of images.entries()) {
      const image = await readImage(
        state,
        file,
        `${at}.images[${imageIndex}]`,
        Math.min(remaining, DETAIL_MAX_IMAGE_BYTES),
      );
      if (image) {
        const { bytes, ...media } = image;
        remaining -= bytes;
        loaded.push({ ...imageCopy, ...media });
      }
    }
    if (loaded.length) sections.push({ ...copy, images: loaded });
  }
  return sections;
}

export function detailTexts(sections: DetailPresentation): (string | undefined)[] {
  return sections.flatMap((section) =>
    section.kind === 'text'
      ? [section.title, section.body]
      : [
          section.title,
          section.description,
          ...section.images.flatMap((image) => [image.alt, image.caption]),
        ],
  );
}

export function detailWithLocales(
  sections: DetailPresentation,
  locales: AtdLocales,
  texts: readonly (string | undefined)[],
): AtdDetailPresentation | undefined {
  if (!sections.length) return undefined;
  const keys = new Set(
    texts.flatMap((text) => {
      const key = text === undefined ? null : localeKey(text);
      return key === null ? [] : [key];
    }),
  );
  return {
    sections,
    locales: Object.fromEntries(
      Object.entries(locales).map(([language, table]) => [
        language,
        Object.fromEntries(Object.entries(table).filter(([key]) => keys.has(key))),
      ]),
    ),
  };
}
