/**
 * Look at something again while it is unresolved, without a timer that runs forever: the delays
 * grow, the list of them ends, and nothing is scheduled while the page is hidden or the (kept-alive)
 * view is not the one on screen. After the last delay the next look is the next time the view is
 * shown, which the view does itself.
 */
import { onActivated, onBeforeUnmount, onDeactivated, watch, type Ref } from 'vue';

export function useBoundedRecheck(active: Ref<boolean>, check: () => Promise<unknown> | unknown, delays: readonly number[]): void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;
  let onScreen = true;
  /** The view is gone for good. A check that was running then must not schedule the next one. */
  let disposed = false;

  const stop = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const hidden = (): boolean => typeof document !== 'undefined' && document.hidden;

  function schedule(): void {
    stop();
    if (disposed || !active.value || !onScreen || hidden() || attempt >= delays.length) return;
    timer = setTimeout(async () => {
      timer = null;
      attempt += 1;
      try {
        await check();
      } catch {
        /* the check reports its own failures */
      }
      schedule();
    }, delays[attempt]);
  }

  // Each time it becomes unresolved again the delays start over; while it stays unresolved they do not.
  watch(active, (now, was) => {
    if (now && !was) attempt = 0;
    schedule();
  }, { immediate: true });

  const onVisibility = (): void => schedule();
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
  onActivated(() => {
    onScreen = true;
    schedule();
  });
  onDeactivated(() => {
    onScreen = false;
    stop();
  });
  onBeforeUnmount(() => {
    disposed = true;
    stop();
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
  });
}
