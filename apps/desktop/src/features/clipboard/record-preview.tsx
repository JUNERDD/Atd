import {
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { Tooltip, TooltipContent, TooltipTrigger } from '@atd/ui/components/tooltip';
import { AppWindow } from 'lucide-react';
import { onWindowVisible } from '../../window-state';
import { ApplicationIcon } from '../computer/application-icon';
import { useApplicationList } from '../quick-panel/use-application-list';
import { FilePath, FilePreview } from './file-preview';
import { usePicture } from './picture-preview';
import { filePaths, type Clip } from './records';

function isVisible() {
  return document.documentElement.dataset.windowVisible === 'true';
}

function SourceIcon({ item }: { item: Clip }) {
  const visible = useSyncExternalStore(onWindowVisible, isVisible);
  // Only a visible legacy record needs the installed-app catalog. Never guess between namesakes.
  const apps = useApplicationList(visible && !item.sourceBundleId);
  let bundleId = item.sourceBundleId;
  if (!bundleId && apps.status === 'ready') {
    const matches = apps.rows.filter((app) => app.name === item.source);
    if (matches.length === 1) bundleId = matches[0]?.bundleId;
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex size-5 items-center justify-center">
          <span className="sr-only">{item.source}</span>
          {bundleId ? (
            <ApplicationIcon bundleId={bundleId} className="size-5" />
          ) : (
            <AppWindow aria-hidden="true" className="size-4 text-muted-foreground" />
          )}
        </span>
      </TooltipTrigger>
      <TooltipContent side="left">{item.source}</TooltipContent>
    </Tooltip>
  );
}

function Picture({ item, children }: { item: Clip; children?: ReactNode }) {
  const { t } = useTranslation('clipboard');
  const visible = useSyncExternalStore(onWindowVisible, isVisible);
  const { data, isError, isFetching } = usePicture(item, visible);
  const host = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const node = host.current;
    if (!node || !data) return;
    // Attach the already decoded image itself, without asking WebKit to load
    // a second <img> or enlarging the 44 px list icon during a cold read.
    node.replaceChildren(data);
    return () => node.replaceChildren();
  }, [data]);
  if (visible && !data && isError && !isFetching) return children ?? t('unavailable');
  if (item.kind === 'file') {
    const path = filePaths(item)[0]!;
    const name = path.split('/').filter(Boolean).at(-1) ?? path;
    return (
      <div className="record-file">
        <figure ref={host} className="clip-file-media" aria-label={name} />
        <strong className="max-w-full truncate font-medium" title={name}>
          {name}
        </strong>
        <div className="text-xs text-muted-foreground">{t('file.snapshot')}</div>
      </div>
    );
  }
  const width = Math.max(1, item.width ?? 1);
  const height = Math.max(1, item.height ?? 1);
  return (
    <figure
      ref={host}
      aria-label={t('type.image')}
      className="record-picture"
      style={
        {
          '--picture-width': `${width * Math.min(1, 190 / height)}px`,
          '--picture-ratio': `${width} / ${height}`,
        } as CSSProperties
      }
    />
  );
}

function Content({ item, children }: { item: Clip; children: ReactNode }) {
  switch (item.kind) {
    case 'file':
      return item.hasSnapshot ? <Picture item={item}>{children}</Picture> : children;
    case 'image':
      return <Picture item={item} />;
    case 'color':
      return (
        <div
          className="record-swatch swatch"
          style={{ '--clip-color': item.text.trim() } as CSSProperties}
          aria-label={item.text}
        />
      );
    case 'link':
      return (
        <div className="record-link">
          {item.details?.host && <h2>{item.details.host}</h2>}
          <p>{item.text}</p>
        </div>
      );
    case 'code':
    case 'text':
      return <pre className="record-plain">{item.text}</pre>;
  }
}

export function RecordPreview({ item, keepSelection }: { item: Clip; keepSelection: () => void }) {
  const { t, i18n } = useTranslation('clipboard');
  const visible = useSyncExternalStore(onWindowVisible, isVisible);
  const [fileIndex, changeFile] = useState(0);
  const paths = item.kind === 'file' ? filePaths(item) : null;
  const fields: [string, ReactNode][] = [
    [t('source'), <SourceIcon key="source" item={item} />],
    [t('kind'), t(`type.${item.kind}`)],
  ];
  const details = item.details;
  switch (item.kind) {
    case 'text':
      if (details?.characters !== undefined) fields.push([t('characters'), details.characters]);
      if (details?.words !== undefined) fields.push([t('words'), details.words]);
      break;
    case 'code':
      if (details?.lines !== undefined) fields.push([t('lines'), details.lines]);
      break;
    case 'image':
      fields.push(
        [t('size'), t('dimensions', { width: item.width, height: item.height })],
        [t('format'), 'PNG'],
      );
      break;
    case 'link':
      if (details?.domain) fields.push([t('domain'), details.domain]);
      break;
    case 'color':
      fields.push(['HEX', item.text.trim()]);
      if (details?.rgb) fields.push(['RGB', details.rgb]);
      break;
    case 'file':
      if (paths)
        fields.push(
          [t('files'), paths.length],
          [t('file.path'), <FilePath key="path" path={paths[fileIndex]!} />],
        );
      break;
  }
  fields.push([t('time'), new Date(item.copiedAt).toLocaleString(i18n.language)]);
  return (
    <ScrollArea
      type="hover"
      scrollHideDelay={0}
      className="record-view flex-1"
      gutter="none"
      scrollShadow
    >
      <section className="record">
        <div className="record-content">
          <Content item={item}>
            {visible && paths && (
              <FilePreview
                item={item}
                paths={paths}
                index={fileIndex}
                change={changeFile}
                keepSelection={keepSelection}
              />
            )}
          </Content>
        </div>
        <dl className="record-info">
          {fields.map(([label, value]) => (
            <div key={label} className="record-field">
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </section>
    </ScrollArea>
  );
}
