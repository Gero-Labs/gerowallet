import { computed, onScopeDispose, ref, watch, type ComputedRef } from 'vue';

/**
 * Whether the dApp has stopped waiting for a WalletConnect request, so an answer would go nowhere.
 * `expiresAt` is the deadline in milliseconds the worker hands the approval screen; without a
 * readable one the request never expires here. The worker checks again before anything is sent.
 */
export function useWcRequestExpired(expiresAt: () => unknown): ComputedRef<boolean> {
  const now = ref(Date.now());
  const deadline = computed(() => {
    const at = Number(expiresAt());
    return Number.isFinite(at) && at > 0 ? at : null;
  });
  const expired = computed(() => deadline.value !== null && now.value >= deadline.value);

  // Ticks rather than one long timeout: a timeout runs late after the computer slept
  let timer: ReturnType<typeof setInterval> | undefined;
  const stop = () => { clearInterval(timer); timer = undefined; };
  watch(deadline, (at) => {
    stop();
    now.value = Date.now();
    if (at === null || expired.value) return;
    timer = setInterval(() => {
      now.value = Date.now();
      if (expired.value) stop();
    }, 1000);
  }, { immediate: true, flush: 'sync' });
  onScopeDispose(stop);
  return expired;
}
