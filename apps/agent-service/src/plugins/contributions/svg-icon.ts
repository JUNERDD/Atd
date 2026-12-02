import {
  DEFAULT_PLUGIN_ICON_STROKE,
  PLUGIN_ICON_GRID,
  PLUGIN_ICON_MAX_ELEMENTS,
  PluginIconElementSchema,
  PluginIconSchema,
  type PluginIcon,
  type PluginIconElement,
  type PluginIconPaint,
} from '@atd/agent-contracts';
import { Value } from 'typebox/value';
import { childElements, parseXml, type XmlElement } from '../../file-loader/xml.js';

/**
 * Turns a plugin's SVG icon into the normalized element list (`plugin-icons.ts`, D9): only the
 * shapes the contract has, read from the attributes that place and paint them, so no script,
 * style, reference, link or transform can survive. Groups without a transform are flattened and
 * pass their fill and stroke down; colors become the current color. The icon must be drawn on the
 * 24-unit grid. What is left out is reported in `problems`, for the plugin's diagnostics.
 */

/** The largest icon file read. */
export const MAX_ICON_BYTES = 32 * 1024;

/** Elements that only describe the icon and are passed over without a problem. */
const DESCRIPTIVE = new Set(['title', 'desc', 'metadata']);
/** Attributes that would change where a shape lands; a shape carrying one is left out. */
const GEOMETRY_CHANGERS = ['transform', 'clip-path', 'mask', 'filter', 'style'];

interface Paint {
  fill: string | undefined;
  stroke: string | undefined;
}

export interface NormalizedIcon {
  icon?: PluginIcon;
  problems: string[];
}

function numberAttribute(element: XmlElement, name: string): number | undefined {
  const raw = element.getAttribute(name);
  if (raw === null || raw.trim() === '') return undefined;
  const value = Number(raw.trim().replace(/px$/, ''));
  return Number.isFinite(value) ? value : Number.NaN;
}

/** The 24-unit grid: a `0 0 24 24` viewBox, or none with a 24 by 24 size. */
function onGrid(root: XmlElement): boolean {
  const viewBox = root.getAttribute('viewBox');
  if (viewBox !== null) {
    const values = viewBox
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    return values.join(' ') === `0 0 ${PLUGIN_ICON_GRID} ${PLUGIN_ICON_GRID}`;
  }
  return (
    numberAttribute(root, 'width') === PLUGIN_ICON_GRID &&
    numberAttribute(root, 'height') === PLUGIN_ICON_GRID
  );
}

/** Fill and stroke as the element and its groups set them; colors only matter as `none` or not. */
function paintOf(element: XmlElement, inherited: Paint): Paint {
  return {
    fill: element.getAttribute('fill') ?? inherited.fill,
    stroke: element.getAttribute('stroke') ?? inherited.stroke,
  };
}

/** The contract's paint for SVG fill and stroke (SVG fills black by default and strokes nothing). */
function contractPaint({ fill, stroke }: Paint): PluginIconPaint | undefined | null {
  const filled = fill !== 'none';
  const stroked = stroke !== undefined && stroke !== 'none';
  if (filled && stroked) return 'both';
  if (filled) return 'fill';
  return stroked ? undefined : null;
}

function points(element: XmlElement): number[] {
  const raw = element.getAttribute('points') ?? '';
  return raw
    .trim()
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(Number);
}

/** One shape in contract form, or a reason it is left out. */
function shape(element: XmlElement, paint: Paint): PluginIconElement | string {
  const painted = contractPaint(paint);
  if (painted === null) return `a ${element.localName} with neither fill nor stroke`;
  const withPaint = painted === undefined ? {} : { paint: painted };
  const n = (name: string) => numberAttribute(element, name) ?? 0;
  const rx = numberAttribute(element, 'rx');
  const ry = numberAttribute(element, 'ry');
  switch (element.localName) {
    case 'path': {
      const evenOdd = element.getAttribute('fill-rule') === 'evenodd';
      return {
        type: 'path',
        d: (element.getAttribute('d') ?? '').trim(),
        ...(evenOdd ? { fillRule: 'evenodd' } : {}),
        ...withPaint,
      };
    }
    case 'circle':
      return { type: 'circle', cx: n('cx'), cy: n('cy'), r: n('r'), ...withPaint };
    case 'ellipse':
      return { type: 'ellipse', cx: n('cx'), cy: n('cy'), rx: n('rx'), ry: n('ry'), ...withPaint };
    case 'rect':
      return {
        type: 'rect',
        x: n('x'),
        y: n('y'),
        width: n('width'),
        height: n('height'),
        ...(rx === undefined ? {} : { rx }),
        ...(ry === undefined ? {} : { ry }),
        ...withPaint,
      };
    case 'line':
      return { type: 'line', x1: n('x1'), y1: n('y1'), x2: n('x2'), y2: n('y2') };
    case 'polyline':
      return { type: 'polyline', points: points(element) };
    case 'polygon':
      return { type: 'polygon', points: points(element), ...withPaint };
    default:
      return `the unsupported element <${element.localName}>`;
  }
}

/** Checks one shape against the contract; an odd point count fails here too. */
function validShape(candidate: PluginIconElement): boolean {
  if (
    (candidate.type === 'polyline' || candidate.type === 'polygon') &&
    candidate.points.length % 2 !== 0
  )
    return false;
  return Value.Check(PluginIconElementSchema, candidate);
}

function collect(
  parent: XmlElement,
  inherited: Paint,
  elements: PluginIconElement[],
  problems: string[],
): void {
  for (const element of childElements(parent)) {
    const name = element.localName;
    if (DESCRIPTIVE.has(name)) continue;
    const changer = GEOMETRY_CHANGERS.find((attribute) => element.getAttribute(attribute) !== null);
    if (changer !== undefined) {
      problems.push(`a <${name}> with "${changer}", which icons cannot use`);
      continue;
    }
    const paint = paintOf(element, inherited);
    if (name === 'g') {
      collect(element, paint, elements, problems);
      continue;
    }
    const found = shape(element, paint);
    if (typeof found === 'string') problems.push(found);
    else if (validShape(found)) elements.push(found);
    else problems.push(`a <${name}> whose geometry is off the grid or malformed`);
  }
}

/** Normalizes the text of an SVG file; without a usable shape there is no icon. */
export function normalizeSvgIcon(source: string): NormalizedIcon {
  if (/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(source))
    return { problems: ['it declares a document type, entities or a stylesheet'] };
  let root: XmlElement;
  try {
    root = parseXml(source);
  } catch (error) {
    return { problems: [error instanceof Error ? error.message : 'it is not XML'] };
  }
  if (root.localName !== 'svg') return { problems: ['its root element is not <svg>'] };
  if (!onGrid(root))
    return {
      problems: [`it is not drawn on a ${PLUGIN_ICON_GRID}-unit grid (viewBox "0 0 24 24")`],
    };
  const strokeWidth = numberAttribute(root, 'stroke-width') ?? DEFAULT_PLUGIN_ICON_STROKE;
  const problems: string[] = [];
  const elements: PluginIconElement[] = [];
  collect(root, paintOf(root, { fill: undefined, stroke: undefined }), elements, problems);
  if (elements.length > PLUGIN_ICON_MAX_ELEMENTS)
    return { problems: [`it has more than ${PLUGIN_ICON_MAX_ELEMENTS} shapes`] };
  const icon = { strokeWidth, elements };
  if (!elements.length || !Value.Check(PluginIconSchema, icon))
    return { problems: [...problems, 'no usable shape or stroke width is left'] };
  return { icon, problems };
}
