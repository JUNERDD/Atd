import { startTransition, Suspense, useEffect, useState } from 'react';
import { onWindowVisible } from '../../window-state';
import type { QuickPanelProps } from './quick-panel';
import { LazyQuickPanel, preloadQuickPanel } from './quick-panel-loader';
import { isQuickPanelOpen } from './use-quick-panel';

/** Delay after initial paint before pre-mounting the closed quick panel and warming its caches. */
const IDLE_WARM_DELAY_MS = 160;

function hasHostWarmTargets(): boolean {
  return Boolean(window.desktop?.service || window.desktop?.files || window.desktop?.computer);
}

function isWindowVisible(): boolean {
  return (
    document.documentElement.dataset.windowVisible !== 'false' &&
    document.visibilityState !== 'hidden'
  );
}

/**
 * Mounts the composer's `@` / `/` popover on demand so initial panel render never pays for cmdk
 * or quick-panel data hooks while keeping `.composer-surface` mounted in place. Once the visible
 * panel settles, preloads and pre-mounts the closed panel during idle time (Popover renders only
 * its virtual anchor while closed) and schedules staggered `@` data warming so the first `@`
 * matches subsequent openings.
 */
export function QuickPanelHost(props: QuickPanelProps) {
  const open = isQuickPanelOpen(props.trigger, props.running);
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);

  useEffect(() => {
    if (mounted) return;
    const surface = props.anchorRef.current;
    if (!surface) return;
    const preload = () => void preloadQuickPanel();
    surface.addEventListener('focusin', preload, { once: true });
    surface.addEventListener('pointerdown', preload, { once: true });
    return () => {
      surface.removeEventListener('focusin', preload);
      surface.removeEventListener('pointerdown', preload);
    };
  }, [mounted, props.anchorRef]);

  useEffect(() => {
    if (!hasHostWarmTargets()) return;
    let cancelled = false;
    let timer: number | undefined;
    let idleId: number | undefined;
    const clearScheduled = () => {
      if (timer !== undefined) {
        window.clearTimeout(timer);
        timer = undefined;
      }
      if (idleId !== undefined && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(idleId);
        idleId = undefined;
      }
    };
    const startWarm = () => {
      if (cancelled || !isWindowVisible()) return;
      clearScheduled();
      timer = window.setTimeout(() => {
        timer = undefined;
        const run = () => {
          idleId = undefined;
          if (cancelled || !isWindowVisible()) return;
          void preloadQuickPanel().then(() => {
            if (!cancelled) startTransition(() => setMounted(true));
          });
          void import('./quick-panel-warm').then((module) => module.scheduleQuickPanelDataWarm());
        };
        if (typeof window.requestIdleCallback === 'function') {
          idleId = window.requestIdleCallback(run, { timeout: 300 });
        } else {
          timer = window.setTimeout(run, 32);
        }
      }, IDLE_WARM_DELAY_MS);
    };
    startWarm();
    const unlisten = onWindowVisible(startWarm);
    document.addEventListener('visibilitychange', startWarm);
    return () => {
      cancelled = true;
      clearScheduled();
      unlisten();
      document.removeEventListener('visibilitychange', startWarm);
    };
  }, []);

  if (!mounted) return null;
  return (
    <Suspense fallback={null}>
      <LazyQuickPanel {...props} />
    </Suspense>
  );
}
