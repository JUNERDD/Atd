import { use, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { File, FileCode2, FileText, Link2 } from 'lucide-react';
import { clipboard, type Clip } from './records';
import { ArtworkContext } from './artwork-cache';

/** Overscan mounts rows before they enter the viewport. A link must also stay in view
 * through a short dwell before the shell may make a network request. */
function IconLookup({
  item: { id, copiedAt, kind },
  visible,
  children,
}: {
  item: Clip;
  visible: boolean;
  children: ReactNode;
}) {
  const { icons } = use(ArtworkContext)!;
  const slot = useRef<HTMLSpanElement>(null);
  const [image, setImage] = useState<string | null | undefined>(() => {
    const cached = icons.get(id);
    return cached?.copiedAt === copiedAt ? cached.image : undefined;
  });
  useLayoutEffect(() => {
    const element = slot.current;
    if (!element || image !== undefined) return;
    let disposed = false;
    let timer: number | undefined;
    async function load(localOnly: boolean) {
      if (disposed || !element?.isConnected) return;
      if (!localOnly && document.documentElement.dataset.windowVisible !== 'true') return;
      // A missing or unavailable icon leaves the record's normal glyph in place.
      const data = await clipboard()
        .icon({ id, localOnly })
        .catch(() => undefined);
      if (disposed || !data) return;
      icons.set(id, { copiedAt, image: data });
      // Each bridge result is bounded to 32 KiB of base64.
      if (icons.size > 64) icons.delete(icons.keys().next().value!);
      setImage(data);
    }
    // Reuse prepared icons as soon as a virtual row mounts. Only a cache
    // miss for a visible link can progress to a new network request.
    void load(true);
    if (!visible || kind !== 'link')
      return () => {
        disposed = true;
      };
    const observer = new IntersectionObserver(
      (entries) => {
        window.clearTimeout(timer);
        if (disposed || (entries.at(-1)?.intersectionRatio ?? 0) < 0.5) return;
        timer = window.setTimeout(() => {
          observer.disconnect();
          void load(false);
        }, 120);
      },
      { threshold: 0.5 },
    );
    observer.observe(element);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [id, copiedAt, kind, icons, image, visible]);
  return (
    <span ref={slot} className="record-symbol" aria-hidden="true">
      {image ? (
        <img
          src={`data:image/png;base64,${image}`}
          alt=""
          draggable={false}
          onError={() => {
            icons.delete(id);
            setImage(null);
          }}
        />
      ) : (
        children
      )}
    </span>
  );
}

export function RecordIcon({
  item,
  visible,
  siteIcons,
}: {
  item: Clip;
  visible: boolean;
  siteIcons: boolean;
}) {
  if (item.kind === 'image')
    return <img className="thumb" alt="" src={`data:image/png;base64,${item.thumbnail}`} />;
  if (item.kind === 'color')
    return (
      <span
        className="thumb swatch"
        style={{ '--clip-color': item.text.trim() } as CSSProperties}
      />
    );
  const site = item.kind === 'link';
  const Glyph = site
    ? Link2
    : item.kind === 'file'
      ? FileText
      : item.kind === 'code'
        ? FileCode2
        : File;
  if (item.kind === 'file' || (site && siteIcons)) {
    return (
      <IconLookup key={`${item.id}:${item.copiedAt}`} item={item} visible={visible}>
        <Glyph />
      </IconLookup>
    );
  }
  return (
    <span className="record-symbol" aria-hidden="true">
      <Glyph />
    </span>
  );
}
