/**
 * The first-spend drill (`firstSpendDrill.ts`, GV-21) of the vault on screen: read from its own
 * history through the page's chain reader while deposits are open, and again whenever the newest
 * transaction of that history changes (the drill spend confirming ends it).
 *
 * `inDrill` is true until the drill is known to be over: while it is read, when it cannot be read,
 * and while it is in force. Receive and the address stay hidden until then, never shown for a moment.
 */
import { computed, getCurrentScope, onScopeDispose, shallowRef, watch, type Ref } from 'vue';
import type { VaultChainReader, VaultHistoryEntry, VaultRecord } from '@/modules/gerovault/contracts';
import { isOwnerWallet, recordDrillState, type DrillState } from './firstSpendDrill';

export function useVaultDrill(
  record: Ref<VaultRecord | undefined>,
  reader: Ref<VaultChainReader | undefined>,
  history: Ref<readonly VaultHistoryEntry[]>,
  active: Ref<boolean>,
  /** Where the state comes from instead of the history (a test hands in its own drill inputs). */
  source?: (record: VaultRecord) => Promise<DrillState>,
) {
  /** Null while it is read, or while the drill does not apply (deposits closed). */
  const state = shallowRef<DrillState | null>(null);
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
      state.value = null;
      const current = record.value;
      if (!on || !current || !r) return;
      const next = await (source ? source(current).catch((): DrillState => ({ kind: 'unknown' })) : recordDrillState(current, r));
      if (mine !== generation) return;
      state.value = next;
      doneFor = next.kind === 'done' ? current.vaultId : undefined;
      doneState = next.kind === 'done' ? next : undefined;
    },
    { immediate: true },
  );
  if (getCurrentScope()) onScopeDispose(() => { generation++; });

  const inDrill = computed(() => active.value && state.value?.kind !== 'done');
  /** Whether this wallet may make the drill deposit: an owner's own wallet only. */
  const mayDeposit = computed(() => !inDrill.value || (!!record.value && isOwnerWallet(record.value)));

  return { state, inDrill, mayDeposit };
}
