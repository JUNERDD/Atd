import type { CSSProperties } from 'react';
import {
  Blocks,
  Briefcase,
  Code2,
  Database,
  FlaskConical,
  ListChecks,
  Palette,
  PenTool,
  Shield,
} from 'lucide-react';
import type { MarketplaceCategory } from '@atd/agent-contracts';
import marketplaceBrands from '@atd/ui/assets/brands/marketplace.json';
import { cn } from '@atd/ui/lib/utils';
import '../providers/providers.css';

type BrandRendering = 'foreground' | 'original-colors';

interface BrandManifestEntry {
  file: string;
  rendering: BrandRendering;
}

// `no-inline` keeps each mark a separate asset instead of inlining every brand into the shared chunk.
const brandAssets = import.meta.glob<string>(
  [
    '../../../../../packages/ui/src/assets/brands/lndev/*.svg',
    '../../../../../packages/ui/src/assets/brands/external/*.{svg,png,ico}',
    '../../../../../packages/ui/src/assets/brands/openai.svg',
  ],
  { eager: true, query: '?url&no-inline', import: 'default' },
);

const manifest = marketplaceBrands as Record<string, BrandManifestEntry>;

const urlByFile = new Map<string, string>();
for (const [path, url] of Object.entries(brandAssets)) {
  const marker = '/assets/brands/';
  const index = path.indexOf(marker);
  if (index !== -1) {
    urlByFile.set(path.slice(index + marker.length), url);
  }
}

const renderingByFile = new Map<string, BrandRendering>();
for (const entry of Object.values(manifest)) {
  renderingByFile.set(entry.file, entry.rendering);
}

function resolveBrand(icon: string | null): { url: string; masked: boolean } | null {
  if (!icon) return null;
  const trimmed = icon.trim();
  if (!trimmed) return null;
  const bySlug = Object.hasOwn(manifest, trimmed) ? manifest[trimmed] : undefined;
  const file = bySlug ? bySlug.file : trimmed;
  const url = urlByFile.get(file);
  if (!url) return null;
  const rendering = bySlug?.rendering ?? renderingByFile.get(file) ?? 'original-colors';
  return { url, masked: rendering === 'foreground' };
}

function CategoryFallbackIcon({
  category,
  className,
}: {
  category?: MarketplaceCategory | undefined;
  className: string;
}) {
  switch (category) {
    case 'business':
      return <Briefcase className={className} />;
    case 'developer':
      return <Code2 className={className} />;
    case 'data':
      return <Database className={className} />;
    case 'productivity':
      return <ListChecks className={className} />;
    case 'design':
      return <PenTool className={className} />;
    case 'science':
      return <FlaskConical className={className} />;
    case 'safety':
      return <Shield className={className} />;
    case 'appearance':
      return <Palette className={className} />;
    case undefined:
      return <Blocks className={className} />;
    default: {
      const _exhaustive: never = category;
      return _exhaustive;
    }
  }
}

/**
 * Fixed light Rhea brand tile matching `project/2121:127287` (`providers.css`): colored marks keep
 * their original palette, monochrome `'foreground'` marks render in dark ink via CSS mask so they
 * stay crisp in dark mode too, and entries without a brand icon fall back to a Lucide category icon.
 */
export function MarketplaceBrand({
  icon,
  category,
  name,
  size = 'md',
}: {
  icon: string | null;
  category?: MarketplaceCategory | undefined;
  name: string;
  size?: 'xs' | 'sm' | 'md' | 'lg' | undefined;
}) {
  const resolved = resolveBrand(icon);
  const frameClass = cn(
    'provider-brand-frame shrink-0',
    size === 'xs'
      ? 'size-4 rounded-sm! p-0.75!'
      : cn(
          'ring-1 ring-border/60',
          size === 'sm'
            ? 'size-6 rounded-md! p-1!'
            : size === 'lg'
              ? 'size-10 rounded-lg! p-2!'
              : 'size-8 rounded-lg! p-1.5!',
        ),
  );
  const markSize =
    size === 'xs' ? 'size-2.5' : size === 'sm' ? 'size-4' : size === 'lg' ? 'size-6' : 'size-5';
  const px = size === 'xs' ? 10 : size === 'sm' ? 16 : size === 'lg' ? 24 : 20;

  return (
    <span aria-hidden="true" title={name} className={frameClass}>
      {resolved?.masked ? (
        <span
          className={cn('provider-brand-mask', markSize)}
          style={{ '--brand-mask-image': `url("${resolved.url}")` } as CSSProperties}
        />
      ) : resolved ? (
        <img
          src={resolved.url}
          width={px}
          height={px}
          loading="lazy"
          decoding="async"
          className={cn('object-contain', markSize)}
          alt=""
        />
      ) : (
        <CategoryFallbackIcon category={category} className={cn('provider-brand-ink', markSize)} />
      )}
    </span>
  );
}
