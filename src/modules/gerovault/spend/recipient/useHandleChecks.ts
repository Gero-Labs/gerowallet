/**
 * The handles a proposal names, looked up again on this device (GV-102). A hint says "the proposer
 * typed $carol for output 1"; it proves nothing. Each device resolves the handle itself and
 * compares the answer with the address the transaction pays:
 *
 * - `matches`: the handle points at that address now;
 * - `changed`: it points elsewhere now (it changed owner, or was moved). The payment still goes to
 *   the address on the sheet; the owner is warned and Sign waits for an acknowledgement;
 * - `unchecked`: no answer (a testnet, the service unreachable). The address is what is paid.
 *
 * A hint for an output that does not exist or does not leave the vault to an outside address is
 * dropped: a handle never labels change or another of the owner's vaults.
 */
import { computed, ref, watch, type Ref } from 'vue';
import type { RecipientHint } from '@/shared/gerovault/proposals/payloads';
import type { ReviewOutput } from '@/modules/gerovault/spend/review';
import { resolveHandle } from './recipientModel';

export type HandleCheck =
  | { readonly state: 'checking' }
  | { readonly state: 'matches' }
  | { readonly state: 'changed'; readonly now: string }
  | { readonly state: 'unchecked' };

export interface HandleCheckRow {
  readonly handle: string;
  readonly check: HandleCheck;
}

/** The hints that name an outgoing payment to an outside address, by output index. */
export function hintsForOutputs(hints: readonly RecipientHint[] | undefined, outputs: readonly ReviewOutput[]): Map<number, string> {
  const external = new Set(outputs.filter(o => o.kind === 'external').map(o => o.index));
  const out = new Map<number, string>();
  for (const hint of hints ?? []) if (external.has(hint.output)) out.set(hint.output, hint.handle);
  return out;
}

export function useHandleChecks(
  hints: () => readonly RecipientHint[] | undefined,
  outputs: () => readonly ReviewOutput[],
  mainnet: () => boolean,
  resolver: typeof resolveHandle = resolveHandle,
): { checks: Ref<ReadonlyMap<number, HandleCheckRow>> } {
  const checks = ref<ReadonlyMap<number, HandleCheckRow>>(new Map());
  let generation = 0;

  // What to look up: re-run only when a handle, its output or that output's address changes.
  const plan = computed(() => {
    const wanted = hintsForOutputs(hints(), outputs());
    const addresses = new Map(outputs().map(o => [o.index, o.address]));
    const key = `${[...wanted].map(([i, h]) => `${i}:${h}:${addresses.get(i)}`).join('|')}|${mainnet()}`;
    return { key, wanted, addresses };
  });

  watch(() => plan.value.key, async () => {
    const { wanted, addresses } = plan.value;
    const mine = ++generation;
    const next = new Map<number, HandleCheckRow>();
    for (const [index, handle] of wanted) next.set(index, { handle, check: { state: 'checking' } });
    checks.value = new Map(next);
    await Promise.all([...wanted].map(async ([index, handle]) => {
      let check: HandleCheck;
      try {
        const resolved = await resolver(handle, mainnet());
        check = resolved.address === addresses.get(index) ? { state: 'matches' } : { state: 'changed', now: resolved.address };
      } catch {
        check = { state: 'unchecked' };
      }
      if (mine !== generation) return;
      next.set(index, { handle, check });
      checks.value = new Map(next);
    }));
  }, { immediate: true });

  return { checks };
}
