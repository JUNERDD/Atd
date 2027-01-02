import {
  use,
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, AlertAction, AlertDescription } from '@atd/ui/components/alert';
import { Button } from '@atd/ui/components/button';
import { Spinner } from '@atd/ui/components/spinner';
import { Tooltip, TooltipContent, TooltipTrigger } from '@atd/ui/components/tooltip';
import { ChevronLeft, ChevronRight, CircleAlert, FileText, Folder } from 'lucide-react';
import { IconButton } from '../../components/icon-button';
import type { CallParams, CallResult } from '../../native-bridge/client';
import { onWindowActive } from '../../window-state';
import { ArtworkContext } from './artwork-cache';
import { clipboard, type Clip } from './records';

type Preview = CallResult<'clips.filePreview'>;
type Access = CallParams<'clips.filePreview'>['access'];

function isActive() {
  return document.documentElement.dataset.windowActive === 'true';
}

export function FilePath({ path }: { path: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="block min-w-0 truncate select-all">{path}</span>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-sm break-all">
        {path}
      </TooltipContent>
    </Tooltip>
  );
}

async function loadPreview(
  item: Pick<Clip, 'id' | 'copiedAt'>,
  index: number,
  access: Access,
): Promise<Preview> {
  const { id, copiedAt } = item;
  const result = await clipboard().filePreview({ id, copiedAt, index, access });
  const data = result.image ?? result.icon;
  if (!data) return result;
  // Commit the artwork and its caption together. In particular, never flash the generic
  // document glyph or an authorization button while a readable image is being decoded.
  const image = new Image();
  image.src = `data:image/png;base64,${data}`;
  try {
    await image.decode();
    return result;
  } catch {
    return {
      status: result.image ? 'unavailable' : result.status,
      ...(result.sourceApp ? { sourceApp: result.sourceApp } : {}),
    };
  }
}

function FileArtwork({
  item,
  index,
  name,
  keepSelection,
  children,
}: {
  item: Clip;
  index: number;
  name: string;
  keepSelection: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation('clipboard');
  const { previews } = use(ArtworkContext)!;
  const key = `${item.id}:${item.copiedAt}:${index}`;
  const [preview, setPreview] = useState<Preview | undefined>(() => previews.get(key));
  const [busy, setBusy] = useState<Access>();
  const { id, copiedAt } = item;
  const active = useSyncExternalStore(onWindowActive, isActive);
  const status = preview?.status;
  const settings = status === 'needsSettings' || status === 'settingsOpened';
  const sourceApp = preview?.sourceApp;

  useLayoutEffect(() => {
    if (!preview || (!preview.image && preview.status !== 'folder')) return;
    if (document.documentElement.dataset.windowVisible !== 'true') return;
    // A cache hit can paint in the first render, without another bridge round trip.
    previews.delete(key);
    previews.set(key, preview);
    if (previews.size > 8) previews.delete(previews.keys().next().value!);
  }, [key, preview, previews]);

  // The host marks the panel inactive before opening Settings. The user can
  // return before the bridge reply, so use the latest value for both orders.
  const load = !preview || (status === 'settingsOpened' && active);
  useEffect(() => {
    if (!load) return;
    let disposed = false;
    void loadPreview({ id, copiedAt }, index, 'automatic').then(
      (value) => {
        if (!disposed) setPreview(value);
      },
      () => {
        if (!disposed) setPreview({ status: 'unavailable' });
      },
    );
    return () => {
      disposed = true;
    };
  }, [id, copiedAt, index, load]);

  async function retry(access: Access) {
    if (busy) return;
    // The first row can be selected implicitly. Keep it selected across a new copy.
    if (access !== 'automatic') keepSelection();
    setBusy(access);
    try {
      const result = await loadPreview(item, index, access);
      if (result.status !== 'cancelled') {
        setPreview(
          !result.image && !result.icon && preview?.icon
            ? { ...result, icon: preview.icon }
            : result,
        );
      }
    } catch {
      setPreview({ ...preview, status: 'unavailable' });
    } finally {
      setBusy(undefined);
    }
  }

  const action = (access: Access, label: string, description?: string) => (
    <Button
      type="button"
      size="sm"
      variant={access === 'file' && (sourceApp || settings) ? 'ghost' : 'outline'}
      className={access === 'application' ? 'min-w-0 shrink' : 'shrink-0'}
      disabled={!!busy || status === 'settingsOpened'}
      aria-busy={busy === access}
      aria-description={description}
      onClick={() => void retry(access)}
    >
      {busy === access && <Spinner data-icon="inline-start" />}
      <span className="pointer-events-none truncate">{label}</span>
    </Button>
  );

  const data = preview?.image ?? preview?.icon;
  return (
    <div className="record-file">
      <div className="clip-file-media" aria-busy={!preview}>
        {!preview ? (
          <span className="clip-file-pending">
            <Spinner />
          </span>
        ) : data ? (
          <img
            className={preview.image ? 'clip-file-thumbnail' : 'size-16 object-contain'}
            src={`data:image/png;base64,${data}`}
            alt={preview.image ? name : ''}
            onError={() => {
              previews.delete(key);
              setPreview({ status: preview.image ? 'unavailable' : preview.status });
            }}
          />
        ) : status === 'folder' ? (
          <Folder className="size-16 text-muted-foreground" />
        ) : (
          <FileText className="size-16 text-muted-foreground" />
        )}
      </div>
      <div className="flex max-w-full items-center gap-2">
        <strong className="min-w-0 truncate font-medium" title={name}>
          {name}
        </strong>
        {children}
      </div>
      <div className="flex w-full items-center justify-center text-xs text-muted-foreground">
        {status === 'snapshot' && t('file.snapshot')}
        {status === 'ready' && t('file.temporary')}
        {status === 'folder' && t('file.folder')}
        {(status === 'unread' || settings) &&
          (sourceApp || settings ? (
            <div className="flex max-w-full min-w-0 items-center gap-2 text-foreground">
              {action(
                'application',
                sourceApp ? t('file.allowApp', { app: sourceApp }) : t('file.choose'),
                settings
                  ? sourceApp
                    ? t('file.appSettingsHint', { app: sourceApp })
                    : t('file.settingsHint')
                  : t('file.appHint', { app: sourceApp }),
              )}
              {action('file', t('file.onlyThis'))}
            </div>
          ) : (
            action('file', t('file.choose'))
          ))}
        {(status === 'denied' ||
          status === 'settingsFailed' ||
          status === 'missing' ||
          status === 'unsupported' ||
          status === 'unavailable' ||
          status === 'mismatch') && (
          <Alert variant="destructive">
            <CircleAlert aria-hidden="true" />
            <AlertDescription>{t(`file.${status}`)}</AlertDescription>
            {status !== 'unsupported' && (
              <AlertAction>{action('automatic', t('reload'))}</AlertAction>
            )}
          </Alert>
        )}
      </div>
    </div>
  );
}

export function FilePreview({
  item,
  paths,
  index,
  change,
  keepSelection,
}: {
  item: Clip;
  paths: string[];
  index: number;
  change: (next: number) => void;
  keepSelection: () => void;
}) {
  const { t } = useTranslation('clipboard');
  const path = paths[index]!;
  const name = path.split('/').filter(Boolean).at(-1) ?? path;
  return (
    <FileArtwork key={index} item={item} index={index} name={name} keepSelection={keepSelection}>
      {paths.length > 1 && (
        <div className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground tabular-nums">
          <IconButton
            label={t('file.previous')}
            disabled={index === 0}
            onClick={() => change(index - 1)}
          >
            <ChevronLeft />
          </IconButton>
          <span aria-live="polite">
            {index + 1} / {paths.length}
          </span>
          <IconButton
            label={t('file.next')}
            disabled={index === paths.length - 1}
            onClick={() => change(index + 1)}
          >
            <ChevronRight />
          </IconButton>
        </div>
      )}
    </FileArtwork>
  );
}
