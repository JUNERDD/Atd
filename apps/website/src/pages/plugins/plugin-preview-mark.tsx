import marketplaceBrands from '../../../../../packages/ui/src/assets/brands/marketplace.json';

// Keep catalog marks as lazy image requests and use the same source artwork as Atd's marketplace.
const assetRoot = '../../../../../packages/ui/src/assets/brands/';
const assets = import.meta.glob<string>(
  [
    '../../../../../packages/ui/src/assets/brands/lndev/*.svg',
    '../../../../../packages/ui/src/assets/brands/external/*.{svg,png,ico}',
    '../../../../../packages/ui/src/assets/brands/openai.svg',
  ],
  { eager: true, query: '?url&no-inline', import: 'default' },
);
const foregroundMarks = new Set<string>(
  Object.values(marketplaceBrands)
    .filter(({ rendering }) => rendering === 'foreground')
    .map(({ file }) => file),
);

/** Source artwork for the compact preview. The card names the plugin below. */
export function PluginPreviewMark({ icon, title }: { icon: string | null; title: string }) {
  const src = icon ? assets[assetRoot + icon] : undefined;
  return (
    <span className="plugin-card__mark" aria-hidden="true">
      {src ? (
        <img
          alt=""
          src={src}
          loading="lazy"
          decoding="async"
          data-foreground={icon && foregroundMarks.has(icon) ? '' : undefined}
        />
      ) : (
        <span>{Array.from(title.replace(/\s+/g, '')).slice(0, 2).join('')}</span>
      )}
    </span>
  );
}
