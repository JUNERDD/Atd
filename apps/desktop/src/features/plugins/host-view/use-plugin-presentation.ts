import { useLayoutEffect, type RefObject } from 'react';
import { isWindowVisible, onPageVisibilityChange } from '../../../window-state';
import type { PluginPresentation } from './plugin-view-store';

const ANCESTOR_ATTRIBUTES = [
  'inert',
  'aria-hidden',
  'hidden',
  'style',
  'class',
  'data-covered',
  'data-ready',
];

function isVisible(node: HTMLElement | null): boolean {
  if (
    !isWindowVisible() ||
    !node?.isConnected ||
    node.closest('[inert], [aria-hidden="true"]') ||
    !node.checkVisibility({ opacityProperty: true, visibilityProperty: true })
  )
    return false;
  const rect = node.getBoundingClientRect();
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    rect.bottom > 0 &&
    rect.right > 0 &&
    rect.top < window.innerHeight &&
    rect.left < window.innerWidth
  );
}

/** A loaded view can still be behind the full call, another pane or a hidden panel.
 * Only the host can acknowledge presentation. Never use plugin content as a receipt. */
export function usePluginPresentation(
  presentation: PluginPresentation | undefined,
  status: 'ready' | 'loading' | 'failed',
  element: RefObject<HTMLElement | null>,
) {
  useLayoutEffect(() => {
    if (!presentation?.pending() || status === 'loading') return;
    if (status === 'failed') return presentation.settle('failed');
    let frame = 0;
    let active = true;
    let resizeObserver: ResizeObserver | null = null;
    let intersectionObserver: IntersectionObserver | null = null;
    let mutationObserver: MutationObserver | null = null;
    const teardown = () => {
      if (!active) return;
      active = false;
      cancelAnimationFrame(frame);
      frame = 0;
      unsubscribeVisible();
      window.removeEventListener('resize', schedule);
      document.removeEventListener('transitionstart', schedule, true);
      document.removeEventListener('transitionend', schedule, true);
      document.removeEventListener('animationend', schedule, true);
      resizeObserver?.disconnect();
      intersectionObserver?.disconnect();
      mutationObserver?.disconnect();
    };
    const verify = () => {
      frame = 0;
      if (!active || !presentation.pending()) {
        teardown();
        return;
      }
      if (isVisible(element.current)) {
        teardown();
        presentation.settle('shown');
      }
    };
    const schedule = () => {
      if (!active || frame) return;
      if (!presentation.pending()) {
        teardown();
        return;
      }
      frame = requestAnimationFrame(verify);
    };
    const unsubscribeVisible = onPageVisibilityChange(schedule);
    window.addEventListener('resize', schedule);
    document.addEventListener('transitionstart', schedule, true);
    document.addEventListener('transitionend', schedule, true);
    document.addEventListener('animationend', schedule, true);
    const node = element.current;
    if (node) {
      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(schedule);
        resizeObserver.observe(node);
      }
      if (typeof IntersectionObserver !== 'undefined') {
        intersectionObserver = new IntersectionObserver(schedule);
        intersectionObserver.observe(node);
      }
      if (typeof MutationObserver !== 'undefined') {
        mutationObserver = new MutationObserver(schedule);
        for (let current: HTMLElement | null = node; current; current = current.parentElement) {
          mutationObserver.observe(current, {
            attributes: true,
            attributeFilter: ANCESTOR_ATTRIBUTES,
          });
        }
      }
    }
    schedule();
    return teardown;
  }, [presentation, status, element]);
}
