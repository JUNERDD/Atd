import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Sparkles } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@atd/ui/components/badge';
import { Button } from '@atd/ui/components/button';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { Skeleton } from '@atd/ui/components/skeleton';
import { BarAction } from '../../components/bar-action';
import { TextPlaceholder } from '../../components/loading-placeholder';
import { useActionFooter } from '../../components/use-overlay-footer';
import { SettingsHeading } from '../settings/settings-heading';

/** The item's state next to its name: on, off, or failing. */
export interface ExtensionPageBadge {
  label: string;
  tone: 'on' | 'off' | 'error';
}

const BADGE_VARIANT = { on: 'secondary', off: 'outline', error: 'destructive' } as const;

/**
 * Whether the heading's description is cut off by its line clamp (settings.css), measured again
 * whenever the page resizes or the text changes, so Show more appears only when there is more.
 */
function useDescriptionClamped(page: RefObject<HTMLElement | null>, text: string | undefined) {
  const [clamped, setClamped] = useState(false);
  useLayoutEffect(() => {
    const paragraph = page.current?.querySelector<HTMLElement>('.settings-heading-description p');
    if (!paragraph) return;
    // The observer reports the paragraph's size once on observing it, then on every change.
    const observer = new ResizeObserver(() =>
      setClamped(paragraph.scrollHeight > paragraph.clientHeight + 1),
    );
    observer.observe(paragraph);
    return () => observer.disconnect();
  }, [page, text]);
  return clamped && Boolean(text);
}

/**
 * The sub-page every plugin, skill, subagent and MCP server opens into, for adding or installing
 * one or for one item's details, laid out like the command editor: a heading with Back, a scrolling body, and a footer
 * floating over it with the AI hand-off at its leading edge and the page's own actions trailing.
 * The page replaces the whole Extensions overview while it is open, so the list's search and tab
 * stay as they were when Back returns to it. A long description stays clamped under the title so
 * the body keeps its room in a short window; Show more below it unclamps it in place.
 */
export function ExtensionPage({
  label,
  title,
  icon,
  badge,
  titleExtra,
  description,
  loadingDescription = false,
  backLabel,
  ai,
  note,
  actions,
  loadingFooter = false,
  children,
}: {
  /** Accessible name of the page region. */
  label: string;
  title: string;
  /** Optional leading icon tile before the page title. */
  icon?: ReactNode | undefined;
  badge?: ExtensionPageBadge | null | undefined;
  /** Controls after the title, such as a plugin's version and its switch. */
  titleExtra?: ReactNode;
  description?: string | undefined;
  /** Reserves the description line with a placeholder bar while the item's metadata loads. */
  loadingDescription?: boolean | undefined;
  /** Accessible name of the header's Back while the page is shown. */
  backLabel: string;
  /** Create or Edit with AI: hands the item to a new panel session seeded with its skill. */
  ai?: { label: string; disabled: boolean; onClick: () => void } | null;
  /** A short note at the footer's leading edge, where the AI hand-off would sit. */
  note?: string;
  /** Trailing footer buttons, such as Cancel and Save. */
  actions?: ReactNode;
  /** Reserves the floating overlay footer while an editable sub-page's record loads. */
  loadingFooter?: boolean | undefined;
  children: ReactNode;
}) {
  const { t } = useTranslation('settings');
  const footerRef = useActionFooter<HTMLElement>();
  const pageRef = useRef<HTMLElement>(null);
  const [expanded, setExpanded] = useState(false);
  const clamped = useDescriptionClamped(pageRef, description);
  const hasFooter = Boolean(ai || note || actions || loadingFooter);
  return (
    <section
      ref={pageRef}
      className="settings-editor extension-page"
      aria-label={label}
      data-description={expanded ? 'full' : undefined}
    >
      <SettingsHeading
        title={title}
        leading={icon}
        titleHint={
          badge || titleExtra ? (
            <>
              {badge ? <Badge variant={BADGE_VARIANT[badge.tone]}>{badge.label}</Badge> : null}
              {titleExtra}
            </>
          ) : null
        }
        description={description}
        scrollDescription
        subpage
        backLabel={backLabel}
      />
      {!description && loadingDescription ? (
        <div className="loading-placeholder-delayed -mt-2" aria-hidden>
          <TextPlaceholder width="twoThirds" />
        </div>
      ) : null}
      {clamped || expanded ? (
        <Button
          type="button"
          variant="link"
          size="xs"
          className="extension-page-more"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? t('extensions.descriptionLess') : t('extensions.descriptionMore')}
        </Button>
      ) : null}
      <ScrollArea
        className="settings-page-scroll"
        {...(hasFooter ? { viewportClassName: 'overlay-footer-fade' } : {})}
        gutter="none"
        scrollShadow
      >
        <div className="settings-editor-inner extension-page-body">{children}</div>
      </ScrollArea>
      {hasFooter ? (
        <footer ref={footerRef} className="editor-footer overlay-footer">
          {loadingFooter && !ai && !note && !actions ? (
            <>
              <span className="loading-placeholder-delayed inline-flex" aria-hidden>
                <Skeleton className="h-8 w-28 rounded-2xl" />
              </span>
              <div className="loading-placeholder-delayed" aria-hidden>
                <Skeleton className="h-8 w-20 rounded-2xl" />
                <Skeleton className="h-8 w-24 rounded-2xl" />
              </div>
            </>
          ) : (
            <>
              {ai ? (
                <BarAction
                  type="button"
                  variant="glass"
                  disabled={ai.disabled}
                  icon={<Sparkles data-icon="inline-start" />}
                  label={ai.label}
                  onClick={ai.onClick}
                />
              ) : note ? (
                <p className="settings-field-note">{note}</p>
              ) : null}
              {actions ? <div>{actions}</div> : null}
            </>
          )}
        </footer>
      ) : null}
    </section>
  );
}
