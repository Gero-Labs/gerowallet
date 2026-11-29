/**
 * The DUST policy events of the History rows on screen (`historyEvents.ts`), read while the History
 * tab is open. Each transaction is read once per vault; a row that could not be read yet is tried
 * again when the history changes (a refresh, the next page). A failed read leaves the row as a plain
 * transaction: the events are a display, as the rest of History is.
 */
import { shallowRef, watch, type Ref } from 'vue';
import type { VaultChainReader, VaultHistoryEntry } from '@/modules/gerovault/contracts';
import { readDustPolicyEvents, type DustPolicyEvent, type PolicyEventVault } from './historyEvents';
import { mappingValidatorFor } from './mappingValidator';

export function useVaultPolicyEvents(
  vault: Ref<PolicyEventVault | undefined>,
  history: Ref<readonly VaultHistoryEntry[]>,
  reader: Ref<VaultChainReader | undefined>,
  enabled: Ref<boolean>,
) {
  const events = shallowRef<ReadonlyMap<string, DustPolicyEvent>>(new Map());
  const examined = new Set<string>();
  let key = '';
  let queue: Promise<void> = Promise.resolve();

  async function run(): Promise<void> {
    const v = vault.value;
    const r = reader.value;
    const k = v ? `${v.network}|${v.stakeScriptHash}` : '';
    if (k !== key) {
      key = k;
      examined.clear();
      events.value = new Map();
    }
    if (!enabled.value || !v || !r || r.network !== v.network || !mappingValidatorFor(v.network)) return;
    const todo = history.value.map(entry => entry.txHash).filter(hash => !examined.has(hash));
    if (todo.length === 0) return;
    let found: Map<string, DustPolicyEvent | null>;
    try {
      found = await readDustPolicyEvents(todo, v, r.txCbor);
    } catch {
      return;
    }
    if (key !== k) return;
    const next = new Map(events.value);
    for (const [hash, event] of found) {
      examined.add(hash);
      if (event) next.set(hash, event);
    }
    events.value = next;
  }

  // One read at a time, so a page that arrives mid-read is not fetched twice.
  const schedule = () => {
    queue = queue.then(run, run);
  };
  watch([() => (vault.value ? `${vault.value.network}|${vault.value.stakeScriptHash}` : ''), history, reader, enabled], schedule, { immediate: true });

  return { events };
}
