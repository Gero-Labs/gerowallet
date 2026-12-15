import { onActivated, onDeactivated, onMounted, ref, watch } from 'vue';
import { refreshStakeAccount } from '@/shared/composables/refreshStakeAccount';
import { getStakeRegistrationState } from '@/shared/utils/stakeRegistration';
import { walletStore } from '@/stores/walletStore';

// A thin sync push can omit a new registration or carry the previous pool and vote.
// Only read the account while this view is active. The background validates the
// wallet identity and publishes the result through the normal wallet store.
export function useStakingRefresh(t: (key: string) => string) {
  const visible = ref(false);
  onMounted(() => { visible.value = true; });
  onActivated(() => { visible.value = true; });
  onDeactivated(() => { visible.value = false; });

  let follow: ((pool: string | null) => void) | undefined;
  watch([
    visible, () => walletStore.isLocked, () => walletStore.loggedWallet?.id,
    () => walletStore.loggedWallet?.network, () => walletStore.loggedWallet?.stakeAddress,
  ], (_, __, cleanup) => {
    const wallet = walletStore.loggedWallet;
    if (!visible.value || walletStore.isLocked || !wallet?.stakeAddress) return;
    const identity = { id: wallet.id, network: wallet.network, stakeAddress: wallet.stakeAddress };
    let timer: ReturnType<typeof setTimeout> | undefined;
    let generation = 0;
    // Submission is not confirmation. Retry only after a submission, with
    // increasing delays, until the indexer sees the requested certificate.
    const delays = [12_000, 15_000, 25_000, 40_000, 60_000, 90_000];
    function start(target?: string | null) {
      clearTimeout(timer);
      const current = ++generation;
      let attempt = 0;
      const read = async () => {
        if (current !== generation) return;
        try {
          const account = await refreshStakeAccount(identity, t);
          if (target === null ? getStakeRegistrationState(account) === false : account.pool_id === target) return;
        } catch {
          // Keep the last known state on a transient lookup failure.
        }
        if (current === generation && target !== undefined && attempt < delays.length) {
          timer = setTimeout(read, delays[attempt++]);
        }
      };
      if (target === undefined) void read();
      else timer = setTimeout(read, delays[attempt++]);
    }
    follow = start;
    start();
    cleanup(() => {
      ++generation;
      clearTimeout(timer);
      follow = undefined;
    });
  });
  return (pool: string | null) => follow?.(pool);
}
