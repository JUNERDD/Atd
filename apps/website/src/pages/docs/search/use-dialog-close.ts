import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router';

/** Keep the search contents in place until the dialog finishes closing. */
export function useSearchDialogClose(
  open: boolean,
  onOpenChange: (open: boolean) => void,
  clearQuery: () => void,
) {
  const returnFocus = useRef<Element | null>(null);
  const destination = useRef<string | null>(null);
  const { pathname } = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    if (open) destination.current = null;
  }, [open]);

  const rememberFocus = () => {
    returnFocus.current = document.activeElement;
  };

  const select = (href: string) => {
    if (!open) return;
    destination.current = href;
    onOpenChange(false);
  };

  const finishClose = (event: Event) => {
    event.preventDefault();
    clearQuery();
    const href = destination.current;
    destination.current = null;
    // Cross-page navigation owns focus. An in-page result or dismissal returns it to the trigger.
    if (href === null || href.split('#', 1)[0] === pathname) {
      if (returnFocus.current instanceof HTMLElement) returnFocus.current.focus();
    }
    if (href !== null) void navigate(href);
  };

  return { rememberFocus, select, finishClose };
}
