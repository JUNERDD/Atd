import { X } from 'lucide-react';
import { Button } from '@atd/ui/components/button';

export function PanelModalClose({
  closeLabel,
  onClose,
  activeHasMedia = false,
}: {
  closeLabel: string;
  onClose: () => void;
  activeHasMedia?: boolean;
}) {
  return activeHasMedia ? (
    <button
      type="button"
      className="panel-modal-media-close"
      aria-label={closeLabel}
      onClick={onClose}
    >
      <X aria-hidden="true" />
    </button>
  ) : (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="panel-modal-close"
      aria-label={closeLabel}
      onClick={onClose}
    >
      <X aria-hidden="true" />
    </Button>
  );
}
