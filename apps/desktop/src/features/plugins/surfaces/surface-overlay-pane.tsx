import { useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { LayerHeader } from '../../agent/transcript/layer-header';
import { closePluginView, type OpenPluginView } from '../host-view/plugin-view-store';
import { usePaneEscape } from '../host-view/use-pane-escape';
import { PluginSurfaceFrame } from './plugin-surface-frame';
import { useSurfaceDescription } from './use-surface-description';

/**
 * One `overlay` surface open in the panel overlay (`App / Plugin view layer · Rhea`,
 * Content=Surface): the way back and "plugin › surface", then the surface filling the rest of
 * the panel body inside an 8px inset, without a hairline. Focus lands on the way back, where
 * Escape goes back too; the surface may close itself (`atd/plugin/close`). It receives what it was
 * opened on, and its messages go to `taskId`, or to a new task while the panel shows none, which
 * `onOpenTask` then shows under the layer.
 */
export function PluginSurfacePane({
  open,
  covered,
  pluginName,
  taskId,
  onOpenTask,
}: {
  open: Extract<OpenPluginView, { kind: 'surface' }>;
  covered: boolean;
  /** The plugin's name until the surface's description names it. */
  pluginName: string;
  taskId: string | null;
  /** Shows the task a message started while the panel showed none. */
  onOpenTask: (taskId: string) => void;
}) {
  const { t } = useTranslation('plugins');
  const pane = useRef<HTMLDivElement>(null);
  const close = useCallback(() => closePluginView(open.key), [open.key]);
  usePaneEscape(pane, close);
  const { pluginId, surface, context } = open.target;
  const shown = useSurfaceDescription(pluginId, surface).data;
  const title = shown?.title ?? open.title;
  return (
    <div
      ref={pane}
      className="plugin-view-pane"
      data-covered={covered || undefined}
      inert={covered}
    >
      <LayerHeader
        parentTitle={shown?.pluginName ?? pluginName}
        title={title}
        backLabel={t('hostView.back')}
        breadcrumbLabel={t('surface.breadcrumb')}
        onBack={close}
      />
      <div className="flex min-h-0 flex-1 flex-col p-2">
        <PluginSurfaceFrame
          pluginId={pluginId}
          surface={surface}
          presentation={open.presentation}
          placement={{
            type: 'overlay',
            context,
            taskId: open.presentation?.taskId ?? taskId,
            onClose: close,
            onOpenTask,
          }}
          title={title}
        />
      </div>
    </div>
  );
}
