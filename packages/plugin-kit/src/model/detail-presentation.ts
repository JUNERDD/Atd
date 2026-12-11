import { Type, type Static } from 'typebox';
import { LocalizedTextSchema } from './primitives.js';

const closed = { additionalProperties: false } as const;
export const DETAIL_MAX_SECTIONS = 8;
export const DETAIL_MAX_IMAGES_PER_GALLERY = 2;
export const DETAIL_MAX_IMAGE_BYTES = 128 * 1024;
export const DETAIL_MAX_TOTAL_IMAGE_BYTES = 512 * 1024;

export const DetailTextSectionSchema = Type.Object(
  {
    kind: Type.Literal('text'),
    title: Type.Optional(LocalizedTextSchema),
    body: LocalizedTextSchema,
  },
  closed,
);

export const DetailGalleryFields = {
  kind: Type.Literal('gallery'),
  title: LocalizedTextSchema,
  description: Type.Optional(LocalizedTextSchema),
};

export const DetailImageFields = {
  alt: LocalizedTextSchema,
  caption: Type.Optional(LocalizedTextSchema),
};

export const DetailImageSchema = Type.Object(
  {
    ...DetailImageFields,
    png: Type.String({
      minLength: 32,
      maxLength: Math.ceil(DETAIL_MAX_IMAGE_BYTES / 3) * 4,
      pattern: '^iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$',
    }),
    width: Type.Integer({ minimum: 1, maximum: 2400 }),
    height: Type.Integer({ minimum: 1, maximum: 1800 }),
  },
  closed,
);
export type DetailImage = Static<typeof DetailImageSchema>;

/** Ordered, read-only content the plugin contributes to its details page. */
export const DetailPresentationSchema = Type.Array(
  Type.Union([
    DetailTextSectionSchema,
    Type.Object(
      {
        ...DetailGalleryFields,
        images: Type.Array(DetailImageSchema, {
          minItems: 1,
          maxItems: DETAIL_MAX_IMAGES_PER_GALLERY,
        }),
      },
      closed,
    ),
  ]),
  { minItems: 1, maxItems: DETAIL_MAX_SECTIONS },
);
export type DetailPresentation = Static<typeof DetailPresentationSchema>;
