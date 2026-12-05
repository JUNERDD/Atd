import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { EditorView } from '@codemirror/view';
import { Blocks } from 'lucide-react';
import type { PluginFileHandler } from '@atd/agent-contracts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@atd/ui/components/dropdown-menu';
import type { FileRef } from '../../client/agent/task-schema';
import { showToast } from '../../components/toast-store';
import { isDiagnosableError, recordErrorBreadcrumb } from '../../lib/errors';
import {
  handoffFailure,
  sendFileToPlugin,
  usePluginFileHandlers,
  type HandoffFailure,
} from './use-plugin-file-handlers';

const FAILURE_KEYS = {
  blocked: 'composer.fileHandoff.blocked',
  trust: 'composer.fileHandoff.trust',
  failed: 'composer.fileHandoff.failed',
  unavailable: 'composer.fileHandoff.unavailable',
  timeout: 'composer.fileHandoff.timeout',
  pluginError: 'composer.fileHandoff.pluginError',
  other: 'composer.fileHandoff.other',
} as const satisfies Record<HandoffFailure, string>;

/**
 * Wires the chip's own element, which CodeMirror owns, so the whole chip (padding included) opens
 * the menu: a right-click or Control-click on any file chip, and a click on one that is not an
 * image (an image's click still edits it), which then also shows the pointing hand. The click
 * places the cursor first, as on any chip. Pressing the chip while the menu is open only closes
 * it. Returns the cleanup.
 */
function wireChipMenu(
  chipRoot: HTMLElement,
  image: boolean,
  menu: { isOpen: () => boolean; open: () => void },
): () => void {
  // Read before the menu's outside-press dismissal, which runs at the document.
  let pressedWhileOpen = false;
  const press = () => {
    pressedWhileOpen = menu.isOpen();
  };
  const contextMenu = (event: MouseEvent) => {
    event.preventDefault();
    menu.open();
  };
  const click = (event: MouseEvent) => {
    if (!event.ctrlKey && !pressedWhileOpen) menu.open();
  };
  chipRoot.addEventListener('pointerdown', press);
  chipRoot.addEventListener('contextmenu', contextMenu);
  if (!image) {
    // `data-action` gives the chip the pointer and hover of a chip whose click acts (chips.css).
    chipRoot.dataset.action = 'menu';
    chipRoot.addEventListener('click', click);
  }
  return () => {
    chipRoot.removeEventListener('pointerdown', press);
    chipRoot.removeEventListener('contextmenu', contextMenu);
    if (!image) {
      delete chipRoot.dataset.action;
      chipRoot.removeEventListener('click', click);
    }
  };
}

/**
 * A file chip in the composer, with the "Send to <plugin>" menu when an enabled plugin takes its
 * type (decisions U5, C26). Without one it renders `content` (the chip's icon and name) alone,
 * and nothing about the chip changes.
 *
 * Radix opens a trigger on pointer-down and cancels that event, which would keep CodeMirror from
 * placing the cursor, so the trigger here only anchors the menu (`disabled`) and `wireChipMenu`
 * opens it.
 */
export function FileChipMenu({
  chipRoot,
  view,
  file,
  image,
  content,
}: {
  chipRoot: HTMLElement;
  view: EditorView;
  file: FileRef;
  image: boolean;
  content: ReactNode;
}) {
  const { t } = useTranslation('panel');
  const handlers = usePluginFileHandlers(file.type);
  const offered = handlers.length > 0;
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const openRef = useRef(false);
  const setMenu = useCallback((next: boolean) => {
    openRef.current = next;
    setOpen(next);
  }, []);

  useEffect(() => {
    if (!offered) return;
    const unwire = wireChipMenu(chipRoot, image, {
      isOpen: () => openRef.current,
      open: () => setMenu(true),
    });
    // A menu whose last plugin went away closes rather than reopening if one comes back.
    return () => {
      unwire();
      setMenu(false);
    };
  }, [chipRoot, image, offered, setMenu]);

  if (!offered) return content;

  const send = async (handler: PluginFileHandler) => {
    const plugin = handler.pluginName;
    setSending(true);
    try {
      await sendFileToPlugin(handler, file);
      showToast({
        kind: 'info',
        text: t('composer.fileHandoff.sent', { plugin }),
        detail: file.name,
      });
    } catch (error) {
      recordErrorBreadcrumb('mutation_error', error);
      const failure = handoffFailure(error);
      showToast({
        kind: 'error',
        text: t(FAILURE_KEYS[failure], { plugin }),
        detail: file.name,
        diagnose: failure === 'other' && isDiagnosableError(error),
      });
    } finally {
      setSending(false);
    }
  };
  // A plugin with two triggers that take this type names each one.
  const label = (handler: PluginFileHandler) =>
    handlers.filter((item) => item.pluginId === handler.pluginId).length > 1
      ? t('composer.fileHandoff.sendToTrigger', {
          plugin: handler.pluginName,
          trigger: handler.trigger,
        })
      : t('composer.fileHandoff.sendTo', { plugin: handler.pluginName });

  return (
    <DropdownMenu open={open} onOpenChange={setMenu}>
      <DropdownMenuTrigger asChild disabled>
        <span>{content}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        // The chip cannot take focus, so closing returns it to the composer.
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (view.dom.isConnected) view.focus();
        }}
      >
        {handlers.map((handler) => (
          <DropdownMenuItem
            key={`${handler.pluginId}\n${handler.trigger}`}
            disabled={sending}
            onSelect={() => void send(handler)}
          >
            <Blocks />
            {label(handler)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
