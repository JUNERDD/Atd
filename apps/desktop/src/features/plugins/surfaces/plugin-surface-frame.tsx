import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { pluginSurfaceDocumentUrl, type PluginSurfaceDescription } from '@atd/agent-contracts';
import { cn } from '@atd/ui/lib/utils';
import { messageOf } from '../../../lib/errors';
import { useColorScheme } from '../../../theme/color-scheme';
import type { PluginPresentation } from '../host-view/plugin-view-store';
import { usePluginPresentation } from '../host-view/use-plugin-presentation';
import { SurfaceError, SurfaceLoading } from './surface-states';
import { useThemeTokens } from './surface-tokens';
import { usePluginSurfaceHost, type SurfacePlacement } from './use-plugin-surface-host';
import { useSurfaceDescription } from './use-surface-description';
import './surfaces.css';

interface SurfaceDocumentProps {
  pluginId: string;
  surface: string;
  revision: string;
  placement: SurfacePlacement;
  title: string;
  onLost: () => void;
  presentation?: PluginPresentation | undefined;
}

/**
 * One load of the surface's document: a sandboxed frame at the plugin origin, with scripts and
 * forms but never this page's origin. It loads unseen behind the placeholder until the surface
 * finished the handshake (`usePluginSurfaceHost`); the frame's URL never changes while mounted.
 */
function SurfaceDocument({
  pluginId,
  surface,
  revision,
  placement,
  title,
  onLost,
  presentation,
}: SurfaceDocumentProps) {
  const { i18n } = useTranslation();
  const theme = useColorScheme();
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const tokens = useThemeTokens();
  const frameRef = useRef<HTMLIFrameElement>(null);
  // The query seeds the document's first paint only; later theme and language changes reach the
  // surface through the protocol, so the frame never reloads for them.
  const [src] = useState(() =>
    pluginSurfaceDocumentUrl({ pluginId, revision, surface }, { theme, lang: locale }),
  );
  const { ready } = usePluginSurfaceHost(frameRef, {
    pluginId,
    surface,
    revision,
    placement,
    theme,
    locale,
    tokens,
    onLost,
  });
  usePluginPresentation(presentation, ready ? 'ready' : 'loading', frameRef);
  return (
    <div className="plugin-surface-stage" data-ready={ready || undefined}>
      {!ready && <SurfaceLoading className="plugin-surface-cover" />}
      <iframe
        ref={frameRef}
        className="plugin-surface-frame"
        src={src}
        title={title}
        sandbox="allow-scripts allow-forms"
        inert={!ready}
      />
    </div>
  );
}

/** Why a described surface cannot be framed, or null when its document can be. */
function blocked(
  description: PluginSurfaceDescription,
  type: SurfacePlacement['type'],
): 'tooLarge' | 'invalid' | 'unavailable' | null {
  if (description.state !== 'ready') return description.state;
  return description.type === type ? null : 'invalid';
}

/**
 * A plugin's embedded surface (C36) in one of the renderer's places for it: a tool card, the
 * panel overlay, its plugin's Settings tab or the home. The service's description decides what
 * shows (`App / Plugin surface frame · Rhea`): placeholders while it loads, the document once it
 * is `ready` and of the place's type, or why not (too large, an unusable document or one of
 * another type, the plugin not running, a failed read) with Retry, which reads the description
 * again and loads a new copy. A newer active revision loads in place of the shown one. The frame
 * sits on the card fill with the large radius; `bordered` adds the hairline inline places use.
 */
export function PluginSurfaceFrame({
  pluginId,
  surface,
  revision,
  placement,
  title,
  presentation,
  bordered = false,
  className,
}: {
  pluginId: string;
  surface: string;
  /** A tool call's revision; the plugin's active one when absent. */
  revision?: string | undefined;
  placement: SurfacePlacement;
  /** The frame's accessible name; the surface's own title or its plugin's name when absent. */
  title?: string | undefined;
  presentation?: PluginPresentation | undefined;
  bordered?: boolean;
  className?: string | undefined;
}) {
  const { t } = useTranslation('plugins');
  const description = useSurfaceDescription(pluginId, surface, revision);
  const [mount, setMount] = useState(0);
  const [lost, setLost] = useState(false);
  const retry = () => {
    setLost(false);
    setMount((count) => count + 1);
    void description.refetch();
  };
  const shown = description.data;
  const changed = presentation && shown?.revision !== presentation.expectedRevision;
  const reason = shown ? (lost || changed ? 'invalid' : blocked(shown, placement.type)) : null;
  useLayoutEffect(() => {
    if (reason || description.isError) presentation?.settle('failed');
  }, [presentation, reason, description.isError]);
  let body;
  if (!shown)
    body = description.isError ? (
      <SurfaceError reason={messageOf(description.error)} onRetry={retry} />
    ) : (
      <SurfaceLoading className="plugin-surface-loading" />
    );
  else if (reason)
    body = (
      <SurfaceError
        reason={t(`surface.failure.${reason}`, { plugin: shown.pluginName })}
        onRetry={retry}
      />
    );
  else
    body = (
      <SurfaceDocument
        key={`${mount} ${shown.revision}`}
        pluginId={pluginId}
        surface={surface}
        revision={shown.revision}
        placement={placement}
        title={title ?? shown.title ?? shown.pluginName}
        presentation={presentation}
        onLost={() => setLost(true)}
      />
    );
  return (
    <div
      className={cn('plugin-surface', className)}
      data-type={placement.type}
      data-bordered={bordered || undefined}
    >
      {body}
    </div>
  );
}
