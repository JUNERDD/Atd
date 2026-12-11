import { RotateCcw, TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AppVersion } from '@atd/agent-contracts';
import { Badge } from '@atd/ui/components/badge';
import { Button } from '@atd/ui/components/button';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { Spinner } from '@atd/ui/components/spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@atd/ui/components/tabs';

interface VersionPreviewProps {
  version: AppVersion;
  current: number;
  busy: boolean;
  reverting: boolean;
  onRevert: (version: number) => void;
}

function AppVersionPreview({ version, current, busy, reverting, onRevert }: VersionPreviewProps) {
  const { t, i18n } = useTranslation('apps');
  const isCurrent = version.n === current;
  const built = new Date(version.updatedAt).toLocaleString(i18n.language, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  return (
    <section className="app-version-preview" aria-busy={reverting || undefined}>
      <div className="app-version-preview-heading">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h3 className="text-lg leading-snug font-semibold">
            {t('detail.versions.item', { version: version.n })}
          </h3>
          {isCurrent && <Badge variant="secondary">{t('detail.versions.current')}</Badge>}
        </div>
        <time className="text-xs text-muted-foreground" dateTime={version.updatedAt}>
          {t('detail.versions.built', { date: built })}
        </time>
      </div>
      <ScrollArea className="app-version-preview-scroll" gutter="auto" scrollShadow>
        <div className="app-version-preview-body">
          {version.summary ? (
            <p className="wrap-anywhere whitespace-pre-line">{version.summary}</p>
          ) : (
            <p className="text-muted-foreground">{t('detail.versions.noSummary')}</p>
          )}
          {!version.typecheck.ok && (
            <p className="app-detail-meta">
              <TriangleAlert aria-hidden="true" className="app-detail-warning-icon" />
              <span>
                {t('detail.versions.typeErrors', { count: version.typecheck.errorCount })}
              </span>
            </p>
          )}
        </div>
      </ScrollArea>
      {!isCurrent && (
        <div className="app-version-preview-action">
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={t('detail.versions.revertLabel', { version: version.n })}
            disabled={busy}
            aria-busy={reverting || undefined}
            onClick={() => onRevert(version.n)}
          >
            {reverting ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <RotateCcw data-icon="inline-start" />
            )}
            {reverting ? t('detail.versions.reverting') : t('detail.versions.revert')}
          </Button>
        </div>
      )}
    </section>
  );
}

/** A compact list of versions with a full preview and one action for the selected version. */
export function AppVersionBrowser({
  versions,
  selected,
  current,
  busy,
  reverting,
  onSelect,
  onRevert,
}: {
  versions: readonly AppVersion[];
  selected: AppVersion;
  current: number;
  busy: boolean;
  reverting: boolean;
  onSelect: (version: number) => void;
  onRevert: (version: number) => void;
}) {
  const { t } = useTranslation('apps');
  const preview = (
    <AppVersionPreview
      key={selected.n}
      version={selected}
      current={current}
      busy={busy}
      reverting={reverting}
      onRevert={onRevert}
    />
  );
  if (versions.length === 1) return preview;

  return (
    <Tabs
      orientation="vertical"
      className="app-version-browser"
      value={String(selected.n)}
      onValueChange={(value) => onSelect(Number(value))}
    >
      <ScrollArea className="app-version-navigation" gutter="none" scrollShadow>
        <TabsList aria-label={t('card.history')}>
          {versions.map(({ n }) => (
            <TabsTrigger key={n} value={String(n)}>
              {t('detail.versions.item', { version: n })}
              {n === current && (
                <span className="text-xs font-normal text-muted-foreground">
                  {t('detail.versions.current')}
                </span>
              )}
            </TabsTrigger>
          ))}
        </TabsList>
      </ScrollArea>
      {versions.map(({ n }) => (
        <TabsContent key={n} value={String(n)} className="app-version-tab">
          {n === selected.n && preview}
        </TabsContent>
      ))}
    </Tabs>
  );
}
