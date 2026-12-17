import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { SettingsDisclosure } from '../settings/settings-disclosure';
import { Ellipsis, Pencil, SquareArrowUpRightExit, SquarePen, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AppDetail, AppSummary } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@atd/ui/components/dropdown-menu';
import { Spinner } from '@atd/ui/components/spinner';
import { IconButton } from '../../components/icon-button';
import { AppIcon } from './app-icon';
import { AppVersionHistory } from './app-versions';
import type { AppIntent } from './use-app-intent';
import './apps.css';

/** Whether the element's line clamp cuts its text off, measured again whenever it resizes. */
function useClamped(ref: RefObject<HTMLElement | null>, text: string) {
  const [clamped, setClamped] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    // The observer reports the size once on observing, then on every change.
    const observer = new ResizeObserver(() =>
      setClamped(element.scrollHeight > element.clientHeight + 1),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, text]);
  return clamped;
}

/**
 * At wide widths the title, description and actions align with the detail content column.
 * At narrower widths the description and actions use the full width below the icon and name.
 */
export function AppDetailHero({
  app,
  detail,
  busy,
  pending,
  onOpen,
  onEdit,
  onRevert,
  onRename,
  onDelete,
}: {
  /** The app as the list has it, shown until its details load. */
  app: AppSummary;
  detail: AppDetail | null;
  busy: boolean;
  pending: AppIntent | null;
  onOpen: () => void;
  onEdit: () => void;
  onRevert: (version: number) => void;
  onRename: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation('apps');
  const { t: tSettings } = useTranslation('settings');
  const shown = detail ?? app;
  const description = shown.description.trim();
  const descriptionRef = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const clamped = useClamped(descriptionRef, description);
  return (
    <header className="app-detail-hero">
      <AppIcon
        appId={app.id}
        revision={shown.revision}
        size="lg"
        className="app-detail-hero-icon"
      />
      <h2 className="app-detail-hero-name" title={shown.name}>
        {shown.name}
      </h2>
      {description && (
        <div className="app-detail-hero-body">
          <p
            ref={descriptionRef}
            className="app-detail-hero-description"
            data-expanded={expanded || undefined}
          >
            {description}
          </p>
          {(clamped || expanded) && (
            <SettingsDisclosure
              className="app-detail-hero-more"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded
                ? tSettings('extensions.descriptionLess')
                : tSettings('extensions.descriptionMore')}
            </SettingsDisclosure>
          )}
        </div>
      )}
      <div className="app-detail-hero-actions">
        <Button
          type="button"
          aria-disabled={busy || undefined}
          aria-busy={pending === 'open' || undefined}
          onClick={onOpen}
        >
          {pending === 'open' ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <SquareArrowUpRightExit data-icon="inline-start" />
          )}
          {t('panel.open')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          aria-disabled={busy || undefined}
          aria-busy={pending === 'edit' || undefined}
          onClick={onEdit}
        >
          {pending === 'edit' ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <SquarePen data-icon="inline-start" />
          )}
          {t('panel.edit')}
        </Button>
        <div className="flex gap-2">
          <AppVersionHistory
            appId={app.id}
            appName={shown.name}
            revision={shown.revision}
            current={shown.currentVersion}
            busy={busy}
            pending={pending}
            onRevert={onRevert}
          />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton
                label={t('panel.more')}
                aria-label={t('panel.moreLabel', { name: shown.name })}
                variant="ghost"
                size="icon"
                tooltip={false}
              >
                <Ellipsis />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuGroup>
                <DropdownMenuItem onSelect={onRename}>
                  <Pencil />
                  {t('panel.rename')}
                </DropdownMenuItem>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem variant="destructive" disabled={busy} onSelect={onDelete}>
                  <Trash2 />
                  {t('panel.delete')}
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </header>
  );
}
