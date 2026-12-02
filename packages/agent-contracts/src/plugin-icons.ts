import { Type, type Static } from 'typebox';

/**
 * Plugin icons (plugin-system plan T5, D9): the normalized element list the service makes from a
 * plugin's 24-unit SVG icon (`plugins/contributions/icons.ts`), so no plugin markup ever reaches a
 * page. The renderer draws it in a `0 0 24 24` box with `currentColor`: every element is stroked
 * with the icon's `strokeWidth`, round caps and joins, and no fill unless its `paint` says so, the
 * way Lucide glyphs draw. Native placements use an SF Symbol name instead.
 */

/** The side of the square grid every icon is drawn on. */
export const PLUGIN_ICON_GRID = 24;
/** Elements one icon may keep; the sanitizer rejects an icon with more. */
export const PLUGIN_ICON_MAX_ELEMENTS = 64;
/** Characters of one path's `d`. */
export const PLUGIN_ICON_MAX_PATH = 4096;
/** Coordinates of one `polyline` or `polygon` (x and y count separately). */
export const PLUGIN_ICON_MAX_POINTS = 256;

/** A coordinate: on the grid, with room for strokes and curves that overhang it. */
const Coordinate = Type.Number({ minimum: -PLUGIN_ICON_GRID, maximum: 2 * PLUGIN_ICON_GRID });
const Length = Type.Number({ minimum: 0, maximum: 2 * PLUGIN_ICON_GRID });

/**
 * How an element is painted with the current color. Absent means `stroke`, the icon style; `fill`
 * fills it without a stroke and `both` does both (a dot drawn as a filled circle, say).
 */
export const PluginIconPaintSchema = Type.Union([Type.Literal('fill'), Type.Literal('both')]);
export type PluginIconPaint = Static<typeof PluginIconPaintSchema>;

const paint = { paint: Type.Optional(PluginIconPaintSchema) };

/** Path data: SVG path commands and numbers only, so it can carry no reference or script. */
const PathDataSchema = Type.String({
  minLength: 1,
  maxLength: PLUGIN_ICON_MAX_PATH,
  pattern: '^[MmLlHhVvCcSsQqTtAaZz0-9eE.,+\\-\\s]+$',
});

const PointsSchema = Type.Array(Coordinate, {
  minItems: 4,
  maxItems: PLUGIN_ICON_MAX_POINTS,
});

/** One drawable element, discriminated by `type`, in grid units. */
export const PluginIconElementSchema = Type.Union([
  Type.Object(
    {
      type: Type.Literal('path'),
      d: PathDataSchema,
      /** The SVG `fill-rule` for a filled path; absent means `nonzero`. */
      fillRule: Type.Optional(Type.Literal('evenodd')),
      ...paint,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    { type: Type.Literal('circle'), cx: Coordinate, cy: Coordinate, r: Length, ...paint },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal('ellipse'),
      cx: Coordinate,
      cy: Coordinate,
      rx: Length,
      ry: Length,
      ...paint,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal('rect'),
      x: Coordinate,
      y: Coordinate,
      width: Length,
      height: Length,
      rx: Type.Optional(Length),
      ry: Type.Optional(Length),
      ...paint,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal('line'),
      x1: Coordinate,
      y1: Coordinate,
      x2: Coordinate,
      y2: Coordinate,
    },
    { additionalProperties: false },
  ),
  /** `points` alternate x and y; an odd count is invalid. */
  Type.Object(
    { type: Type.Literal('polyline'), points: PointsSchema },
    { additionalProperties: false },
  ),
  Type.Object(
    { type: Type.Literal('polygon'), points: PointsSchema, ...paint },
    { additionalProperties: false },
  ),
]);
export type PluginIconElement = Static<typeof PluginIconElementSchema>;
export type PluginIconElementType = PluginIconElement['type'];

/** A normalized plugin icon. */
export const PluginIconSchema = Type.Object(
  {
    /** Stroke width in grid units; the source SVG's, else 2. */
    strokeWidth: Type.Number({ exclusiveMinimum: 0, maximum: 4 }),
    elements: Type.Array(PluginIconElementSchema, {
      minItems: 1,
      maxItems: PLUGIN_ICON_MAX_ELEMENTS,
    }),
  },
  { additionalProperties: false },
);
export type PluginIcon = Static<typeof PluginIconSchema>;

/** The stroke width of an icon whose source sets none, as Lucide draws. */
export const DEFAULT_PLUGIN_ICON_STROKE = 2;

/**
 * An SF Symbol name for native placements (the menu bar, the selection toolbar, the mini panel).
 * The shell drops a name `NSImage(systemSymbolName:)` cannot resolve.
 */
export const SfSymbolNameSchema = Type.String({
  minLength: 1,
  maxLength: 128,
  pattern: '^[a-z0-9.]+$',
});
