/**
 * A vault this wallet holds no key of (GV-153): followed as a viewer, or prepared for as a proposer.
 * The pages read the wallet's keyless records (`keylessVaultStore`) and the vault's read context,
 * built from the stored manifest (`keylessReadContextOf`), never from a `VaultRecord`, so nothing
 * here reaches a signing, spending or index path.
 */
import { computed, inject, ref, shallowRef, watch, type InjectionKey, type Ref } from 'vue';
import { keylessVaultStore } from '@/db/keylessVaultStore';
import type { KeylessVaultRecord, KeylessVaultStore } from '@/modules/gerovault/contracts';
import { keylessReadContextOf, type VaultReadContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { useGerovaultWallet } from '@/modules/gerovault/detail/context';

export const GEROVAULT_KEYLESS_STORE: InjectionKey<Pick<KeylessVaultStore, 'list' | 'get'>> = Symbol('gerovault.keylessStore');

export function useKeylessStore(): Pick<KeylessVaultStore, 'list' | 'get'> {
  return inject(GEROVAULT_KEYLESS_STORE, null) ?? keylessVaultStore;
}

/** The logged wallet's keyless vaults, oldest first. Empty without a wallet or a store to read. */
export function useKeylessVaultList() {
  const store = useKeylessStore();
  const wallet = useGerovaultWallet();
  const vaults = shallowRef<readonly KeylessVaultRecord[]>([]);
  async function reload(): Promise<void> {
    const w = wallet();
    if (!w) {
      vaults.value = [];
      return;
    }
    try {
      vaults.value = await store.list(w.walletId);
    } catch {
      // The keyless list is never the reason the vaults page fails: the owners' list says so itself.
      vaults.value = [];
    }
  }
  return { vaults, reload };
}

export type KeylessVaultLoad =
  | { readonly status: 'loading' }
  | { readonly status: 'unavailable'; readonly reason: 'no_wallet' | 'not_found' | 'store' | 'invalid' }
  | { readonly status: 'ready'; readonly walletId: number; readonly record: KeylessVaultRecord; readonly context: VaultReadContext };

/** One keyless vault of the logged wallet, with its read context. */
export function useKeylessVault(vaultId: Ref<string>) {
  const store = useKeylessStore();
  const wallet = useGerovaultWallet();
  const load = ref<KeylessVaultLoad>({ status: 'loading' });
  let generation = 0;
  async function reload(): Promise<void> {
    const current = ++generation;
    const settle = (next: KeylessVaultLoad) => {
      if (current === generation) load.value = next;
    };
    const w = wallet();
    if (!w) return settle({ status: 'unavailable', reason: 'no_wallet' });
    let record: KeylessVaultRecord | undefined;
    try {
      record = await store.get(w.walletId, vaultId.value);
    } catch (error) {
      return settle({ status: 'unavailable', reason: (error as { code?: string })?.code === 'INVALID_INPUT' ? 'not_found' : 'store' });
    }
    if (!record) return settle({ status: 'unavailable', reason: 'not_found' });
    try {
      settle({ status: 'ready', walletId: w.walletId, record, context: await keylessReadContextOf(record) });
    } catch {
      settle({ status: 'unavailable', reason: 'invalid' });
    }
  }
  watch(vaultId, () => { void reload(); }, { immediate: true });
  const ready = computed(() => (load.value.status === 'ready' ? load.value : null));
  return { load, ready, reload };
}
