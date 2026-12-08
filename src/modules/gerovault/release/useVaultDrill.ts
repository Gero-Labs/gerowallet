/**
 * The recommended first test (`firstSpendDrill.ts`, GV-21) of the vault on screen: read from its own
 * history through the page's chain reader while deposits are open, and again whenever the newest
 * transaction of that history changes (the test spend confirming ends it).
 *
 * `suggestTest` is true only while the vault is known not to have spent yet, the wallet is one of its
 * owners and the owner has not skipped the suggestion on this device. It is a suggestion only:
 * nothing is limited or hidden while it shows.
 */
import { computed, getCurrentScope, onScopeDispose, shallowRef, watch, type Ref } from 'vue';
import type { VaultChainReader, VaultHistoryEntry, VaultRecord } from '@/modules/gerovault/contracts';
import { recordDrillState, type DrillState } from './firstSpendDrill';
import { firstTestSkipped, skipFirstTest } from './firstTestMemory';

export function useVaultDrill(
  record: Ref<VaultRecord | undefined>,
  reader: Ref<VaultChainReader | undefined>,
  history: Ref<readonly VaultHistoryEntry[]>,
  active: Ref<boolean>,
  /** Where the state comes from instead of the history (a test hands in its own drill inputs). */
  source?: (record: VaultRecord) => Promise<DrillState>,
) {
  /** Null while the first read for a vault runs, or while the drill does not apply (deposits closed). */
  const state = shallowRef<DrillState | null>(null);
  /** The vault `state` answers for: a re-read for the same vault keeps it until the new answer. */
  let shownFor: string | undefined;
  /** The vault whose drill was found over, and that answer: it stays over, so it is not read again on every block. */
  let doneFor: string | undefined;
  let doneState: DrillState | undefined;
  let generation = 0;

  watch(
    () => [record.value?.vaultId, reader.value, active.value, history.value[0]?.txHash] as const,
    async ([vaultId, r, on]) => {
      const mine = ++generation;
      // Deposits closed for a moment (the funding check runs again after every record reload) and open
      // again: the drill found over is shown as over at once, never as hidden for the drill.
      if (on && vaultId !== undefined && doneFor === vaultId && doneState) {
        state.value = doneState;
        return;
      }
      const current = record.value;
      if (!on || !current || !r) {
        state.value = null;
        shownFor = undefined;
        return;
      }
      // Read again for the same vault (a new block, a reloaded record, a new reader): the last answer
      // stays on screen until the new one arrives, so the suggestion does not blink on every sync.
      if (shownFor !== current.vaultId) state.value = null;
      const next = await (source ? source(current).catch((): DrillState => ({ kind: 'unknown' })) : recordDrillState(current, r));
      if (mine !== generation) return;
      state.value = next;
      shownFor = current.vaultId;
      doneFor = next.kind === 'done' ? current.vaultId : undefined;
      doneState = next.kind === 'done' ? next : undefined;
    },
    { immediate: true },
  );
  if (getCurrentScope()) onScopeDispose(() => { generation++; });

  /** Bumped when the owner skips the suggestion, so it hides at once. */
  const skips = shallowRef(0);
  const isOwner = computed(() => (record.value?.participants ?? []).some(p => p.self && p.role === 'owner'));
  const suggestTest = computed(() => {
    void skips.value;
    const vaultId = record.value?.vaultId;
    return active.value && isOwner.value && state.value?.kind === 'in_force' && !!vaultId && !firstTestSkipped(vaultId);
  });
  /** The owner chose not to make the test on this device: the suggestion stays hidden here. */
  function skipTest(): void {
    const vaultId = record.value?.vaultId;
    if (!vaultId) return;
    skipFirstTest(vaultId);
    skips.value++;
  }

  return { state, suggestTest, skipTest };
}
