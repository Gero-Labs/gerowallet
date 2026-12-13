/**
 * Refresh on an interval only while the view is on screen: the component mounted (or re-activated
 * in a kept-alive page) AND the browser tab visible. Hidden, the timer is stopped; on coming back
 * after at least one interval the view is refreshed once and the timer starts again.
 *
 * Call from a component's setup. Every timer and listener is removed on unmount.
 */
import { onActivated, onDeactivated, onMounted, onUnmounted } from 'vue';

export function useMarketViewPolling(refresh: () => unknown, intervalMs: number): { lastRun: () => number } {
  let timer: ReturnType<typeof setInterval> | null = null;
  let active = false;
  let last = 0;

  const run = () => {
    last = Date.now();
    void refresh();
  };
  const stop = () => {
    if (timer) clearInterval(timer);
    timer = null;
  };
  const start = () => {
    stop();
    if (!active || document.hidden) return;
    if (last > 0 && Date.now() - last >= intervalMs) run();
    timer = setInterval(() => {
      if (document.hidden) return stop();
      run();
    }, intervalMs);
  };
  const onVisibility = () => (document.hidden ? stop() : start());

  onMounted(() => {
    active = true;
    last = Date.now(); // the view's own first load ran in setup / on mount
    document.addEventListener('visibilitychange', onVisibility);
    start();
  });
  onActivated(() => {
    active = true;
    start();
  });
  onDeactivated(() => {
    active = false;
    stop();
  });
  onUnmounted(() => {
    active = false;
    stop();
    document.removeEventListener('visibilitychange', onVisibility);
  });

  return { lastRun: () => last };
}
