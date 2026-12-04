import type { PluginIcon, PluginIconElement } from '@atd/agent-contracts';
import { cn } from '@atd/ui/lib/utils';

/**
 * A plugin command's or view's icon (`PluginIcon`, normalized by the service), drawn the way a
 * Lucide glyph draws: a 24-unit box in `currentColor`, stroked with round caps and joins, so it
 * sizes and colors like the Lucide icons beside it. Without an icon it shows the plugin's initial
 * on its source badge's translucent wash, so an entry still says where it comes from and the tile
 * lets the card or glass under it show through. Not to be confused with the settings `PluginIcon`,
 * which marks a plugin's origin.
 */
export function PluginGlyph({
  icon,
  name,
  className,
}: {
  icon?: PluginIcon | undefined;
  /** The plugin's name; its first letter is the fallback. */
  name: string;
  className?: string;
}) {
  if (icon === undefined) {
    return (
      <span
        aria-hidden
        className={cn(
          'inline-flex size-4 shrink-0 items-center justify-center rounded-sm bg-(--ata-surface-raised-wash) text-xs leading-none font-medium text-muted-foreground',
          className,
        )}
      >
        {initialOf(name)}
      </span>
    );
  }
  return (
    <svg
      aria-hidden
      xmlns="http://www.w3.org/2000/svg"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={icon.strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      {icon.elements.map((element, index) => (
        // The list is the icon itself: it never reorders, so the index is its identity.
        <IconElement key={index} element={element} />
      ))}
    </svg>
  );
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** The first letter of a name, as a person reads it (a whole emoji or accented letter). */
function initialOf(name: string): string {
  const first = graphemes.segment(name.trim())[Symbol.iterator]().next().value?.segment;
  return first === undefined ? '?' : first.toLocaleUpperCase();
}

/** Fill and stroke for an element's `paint`: absent strokes only, as the icon style does. */
function paintOf(paint: 'fill' | 'both' | undefined) {
  if (paint === 'fill') return { fill: 'currentColor', stroke: 'none' };
  if (paint === 'both') return { fill: 'currentColor' };
  return {};
}

function IconElement({ element }: { element: PluginIconElement }) {
  switch (element.type) {
    case 'path':
      return (
        <path
          d={element.d}
          {...(element.fillRule === undefined ? {} : { fillRule: element.fillRule })}
          {...paintOf(element.paint)}
        />
      );
    case 'circle':
      return <circle cx={element.cx} cy={element.cy} r={element.r} {...paintOf(element.paint)} />;
    case 'ellipse':
      return (
        <ellipse
          cx={element.cx}
          cy={element.cy}
          rx={element.rx}
          ry={element.ry}
          {...paintOf(element.paint)}
        />
      );
    case 'rect':
      return (
        <rect
          x={element.x}
          y={element.y}
          width={element.width}
          height={element.height}
          {...(element.rx === undefined ? {} : { rx: element.rx })}
          {...(element.ry === undefined ? {} : { ry: element.ry })}
          {...paintOf(element.paint)}
        />
      );
    case 'line':
      return <line x1={element.x1} y1={element.y1} x2={element.x2} y2={element.y2} />;
    case 'polyline':
      return <polyline points={element.points.join(' ')} />;
    case 'polygon':
      return <polygon points={element.points.join(' ')} {...paintOf(element.paint)} />;
  }
}
