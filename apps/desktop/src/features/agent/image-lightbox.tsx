import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@atd/ui/components/dialog';
import type { FileRef } from '../../client/agent/task-schema';
import { LazyResourceImage } from './resource-image';

/** The thumbnail's loaded image: its local URL and natural size. */
interface Loaded {
  src: string;
  width: number;
  height: number;
}

/**
 * An attached image's thumbnail that opens the whole image in a lightbox: the shared `Dialog`,
 * fitted to the window, which Escape, the close button or a click outside dismisses. The lightbox
 * shows the thumbnail's already loaded image at its natural size, so the centred dialog has its
 * final size in its first frame instead of growing around a late image; until the thumbnail has
 * loaded (or when it cannot) there is nothing to open.
 */
type Props =
  | { file: FileRef; variant?: 'thumbnail' | 'wide' }
  | { preview: { name: string; jpegBase64: string }; onReady: () => void };

export function ImageLightbox(props: Props) {
  const { t } = useTranslation('tasks');
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const name = 'preview' in props ? props.preview.name : props.file.name;
  function reveal(image: HTMLImageElement) {
    setLoaded({ src: image.currentSrc, width: image.naturalWidth, height: image.naturalHeight });
    if ('preview' in props) props.onReady();
  }
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button
          type="button"
          className="image-lightbox-trigger"
          aria-label={t('files.previewImage', { name })}
          disabled={!loaded}
        >
          {'preview' in props ? (
            <img
              src={`data:image/jpeg;base64,${props.preview.jpegBase64}`}
              alt={name}
              className="max-h-48 max-w-full rounded-lg border object-contain"
              onLoad={(event) => reveal(event.currentTarget)}
            />
          ) : (
            <LazyResourceImage
              file={props.file}
              variant={props.variant ?? 'thumbnail'}
              onLoad={reveal}
            />
          )}
        </button>
      </DialogTrigger>
      {loaded && (
        <DialogContent className="image-lightbox" aria-describedby={undefined}>
          <DialogTitle className="sr-only">{name}</DialogTitle>
          <img
            src={loaded.src}
            width={loaded.width}
            height={loaded.height}
            alt={name}
            className="image-lightbox-image"
          />
        </DialogContent>
      )}
    </Dialog>
  );
}
