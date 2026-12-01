/**
 * The deposit guard (`depositGuard.ts`) for a Send screen: it reads the logged wallet's stored
 * vaults and answers whether the destinations may be paid.
 *
 * - `block` follows the destinations the screen gives, for the note beside the address and to
 *   keep the review step closed.
 * - `check()` answers again from a fresh read of the store, for the moment the screen moves to
 *   review and the moment right before it signs, so a pasted or edited address cannot slip past.
 *
 * Only an address locked by a script can be a vault's, so the store is read only for those. When
 * the store cannot be read, such an address is refused (`STORE_UNAVAILABLE`), never let through:
 * the wallet could not tell whether it is one of its own closed vaults. A key address never is.
 *
 * This file stays light (no vault library at load): the wallet's Send screens import it, and the
 * guard and the vault store are loaded the first time a destination is a script address.
 */
import { getCurrentScope, inject, onScopeDispose, shallowRef, watch } from 'vue';
import { displayLabel } from '@/shared/gerovault/labels';
import type { VaultStore } from '@/modules/gerovault/contracts';
import { GEROVAULT_FUNDING_VERIFIER, GEROVAULT_STORE, GEROVAULT_WALLET, loggedGerovaultWallet } from './contextKeys';
import { anyScriptAddress } from './scriptAddress';
import type { DepositGuardResult } from './depositGuard';

export type DepositBlock =
  | Extract<DepositGuardResult, { blocked: true }>
  | { readonly blocked: true; readonly reason: 'STORE_UNAVAILABLE'; readonly vaultId?: undefined; readonly vaultName?: undefined };

type Addresses = readonly (string | null | undefined)[];
type Translate = (key: string, params?: Record<string, unknown>) => string;

/** The refusal in one line, for a snackbar or an error field (the note says more). */
export function depositBlockMessage(block: DepositBlock, t: Translate): string {
  if (block.reason === 'STORE_UNAVAILABLE') return t('gerovault.sendGuard.unavailable');
  const name = block.vaultName ? displayLabel(block.vaultName) : t('gerovault.detail.overview.unnamed');
  return t('gerovault.sendGuard.blocked', { name });
}

/** The wallet's own vault store, loaded when first needed. */
async function walletVaultStore(): Promise<VaultStore> {
  return (await import('@/db/vaultStore')).vaultStore;
}

export function useDepositGuard(destinations: () => Addresses) {
  // The same injections as the vault screens (`context.ts`), so a test hands in its own.
  const injectedStore = inject(GEROVAULT_STORE, null);
  const wallet = inject(GEROVAULT_WALLET, null) ?? loggedGerovaultWallet;
  const injectedVerifier = inject(GEROVAULT_FUNDING_VERIFIER, null);
  const block = shallowRef<DepositBlock | null>(null);
  let generation = 0;

  /**
   * Whether `addresses` need the store at all, answered at once: false when none is locked by a
   * script (or no Cardano wallet is logged in), so a screen can skip the asynchronous check.
   */
  function mayBlock(addresses: Addresses): boolean {
    const logged = wallet();
    return !!logged && logged.network !== undefined && anyScriptAddress(addresses);
  }

  /** Whether this wallet may pay `addresses`. Never throws. */
  async function evaluate(addresses: Addresses): Promise<DepositBlock | null> {
    const logged = wallet();
    if (!logged || logged.network === undefined || !mayBlock(addresses)) return null;
    try {
      // Without an injected verifier, the wallet's own (the background's answer for the stored
      // vault, as the vault screens ask it): a vault this device verified takes a deposit.
      const [store, guard, verifier] = await Promise.all([
        injectedStore ?? walletVaultStore(),
        import('./depositGuard'),
        injectedVerifier ?? import('./context').then(context => context.walletFundingVerifier),
      ]);
      const records = await store.list(logged.walletId, { network: logged.network });
      const result = await guard.firstBlockedDeposit(addresses, records, logged.network, verifier);
      return result.blocked ? result : null;
    } catch {
      return { blocked: true, reason: 'STORE_UNAVAILABLE' };
    }
  }

  /**
   * A fresh answer for `addresses`, or for the screen's destinations. A refusal is also shown
   * (`block`), so the screen can say why it stopped.
   */
  async function check(addresses: Addresses = destinations()): Promise<DepositBlock | null> {
    const mine = ++generation;
    const result = await evaluate(addresses);
    if (result || mine === generation) block.value = result;
    return result;
  }

  watch(
    () => [destinations().join('\n'), wallet()?.walletId, wallet()?.network],
    () => {
      const mine = ++generation;
      // An edit drops the last answer at once, so a note never names the vault of an address
      // that is no longer there; the new answer follows.
      block.value = null;
      void evaluate(destinations()).then(result => {
        if (mine === generation) block.value = result;
      });
    },
    { immediate: true },
  );
  if (getCurrentScope()) onScopeDispose(() => { generation++; });

  return { block, check, mayBlock };
}
