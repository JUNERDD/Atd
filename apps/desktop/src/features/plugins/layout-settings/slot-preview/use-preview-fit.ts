import { useLayoutEffect, type RefObject } from 'react';

/**
 * The smallest scale a stage draws its place at, where the menu's 14px text is still read at a
 * glance; a place that needs more room than that is cut there instead (`PreviewClip`).
 */
const MIN_SCALE = 0.75;

/**
 * Scales a stage's place down so all of it shows. A stage beside the card's list is as tall as the
 * list (slot-preview.css), and a place with few rows draws taller than its list: a task's menu has
 * a task above it and a menu's inset around rows that the list does not. The place is drawn at the
 * scale that fits its whole height into the stage, between `MIN_SCALE` and 1, and laid out at the
 * stage's size divided by that scale, so it keeps its shape and its clipped list gains the room.
 * The stylesheet says when a stage fits its place (`--layout-preview-fit`, set only beside the
 * list); a stage above its list keeps the place at full size, its list cut to a few rows.
 */
export function usePreviewFit(stage: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const box = stage.current;
    const panel = box?.firstElementChild;
    if (!box || !(panel instanceof HTMLElement)) return;
    const clip = panel.querySelector<HTMLElement>('.layout-preview-clip');
    const list = clip?.firstElementChild;
    const fit = () => {
      let scale = 1;
      if (getComputedStyle(box).getPropertyValue('--layout-preview-fit').trim() === '1') {
        // The place's whole height: its laid-out height with its list's cut taken back out.
        const natural =
          panel.offsetHeight +
          (clip && list instanceof HTMLElement ? list.offsetHeight - clip.clientHeight : 0);
        if (natural > 0) scale = Math.min(1, Math.max(MIN_SCALE, box.clientHeight / natural));
      }
      const next = scale < 1 ? scale.toFixed(3) : '';
      if (box.style.getPropertyValue('--layout-preview-scale') === next) return;
      if (next) box.style.setProperty('--layout-preview-scale', next);
      else box.style.removeProperty('--layout-preview-scale');
    };
    // The stage's room, the place's own layout and its list's rows each change what fits; the
    // place's layout also follows the scale, which this sets once more to the same value.
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    observer.observe(panel);
    if (list) observer.observe(list);
    return () => observer.disconnect();
  }, [stage]);
}
