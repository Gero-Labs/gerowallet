/**
 * The deposit guard (`depositGuard.ts`) for a Send screen: it reads the logged wallet's stored
 * vaults and answers whether the destinations may be paid.
 *
 * - `block` follows the destinations the screen gives, for the note beside the address and to
 *   keep the review step closed.
 * - `check()` answers again from a fresh read of the store, for the moment the screen moves to
 *   review and the moment right before it signs, so a pasted or edited address cannot slip past.
 *
 * A vault on a network closed to new value (`releaseGate.ts`: mainnet while its flag is off or
 * unknown) takes no deposit from this wallet at all (`RELEASE_CLOSED`), and a deposit that would
 * take a vault past its release cap is refused once the transaction is built (GV-37; no network has
 * a cap since 8 Dec 2026).
 *
 * The funding gate only warns (decided 8 Dec 2026: anyone can deposit): a vault not accepted yet, one
 * with no manifest, one not verified on this device, or the vault's script under another stake part
 * (`DEPOSIT_WARNINGS`) is answered as a block until the user confirms it (`confirm`). A confirmation
 * covers that one warning on that one address: another address of the same vault, or another
 * warning, asks again. A Send screen calls `reset()` whenever a new payment starts, so nothing
 * confirmed for one payment carries over to the next. The note says what the risk is.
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
import { priceStore } from '@/stores/priceStore';
import type { VaultStore } from '@/modules/gerovault/contracts';
import { GEROVAULT_FUNDING_VERIFIER, GEROVAULT_STORE, GEROVAULT_WALLET, loggedGerovaultWallet } from './contextKeys';
import { anyScriptAddress } from './scriptAddress';
import type { CapGuardResult, DepositGuardResult } from './depositGuard';
import { usdText } from '@/modules/gerovault/release/releaseCaps';
import { GEROVAULT_CAP_INPUTS, GEROVAULT_NETWORK_GATE, type GerovaultCapInputs } from './contextKeys';
import { vaultNetworkOpenNow } from '@/modules/gerovault/release/releaseGate';

export type DepositBlock =
  | Extract<DepositGuardResult, { blocked: true }>
  | Extract<CapGuardResult, { blocked: true }>
  | { readonly blocked: true; readonly reason: 'STORE_UNAVAILABLE'; readonly vaultId?: undefined; readonly vaultName?: undefined };

/** A transaction output, as the release cap reads it (GV-37). */
type CapOutput = { readonly address: unknown; readonly value: { readonly coins: bigint; readonly assets?: ReadonlyMap<unknown, unknown> } };

type Addresses = readonly (string | null | undefined)[];
type Translate = (key: string, params?: Record<string, unknown>) => string;

/** The deposit checks that only warn: the user can confirm them and send anyway. */
export const DEPOSIT_WARNINGS: readonly string[] = Object.freeze(['CANDIDATE', 'NO_MANIFEST', 'NOT_VERIFIED', 'OTHER_ADDRESS']);

/** Whether `block` is a warning the user can confirm, rather than a refusal. */
export function isDepositWarning(block: DepositBlock): block is DepositBlock & { readonly vaultId: string } {
  return DEPOSIT_WARNINGS.includes(block.reason) && typeof block.vaultId === 'string';
}

/** The refusal in one line, for a snackbar or an error field (the note says more). */
export function depositBlockMessage(block: DepositBlock, t: Translate): string {
  if (block.reason === 'STORE_UNAVAILABLE') return t('gerovault.sendGuard.unavailable');
  const name = block.vaultName ? displayLabel(block.vaultName) : t('gerovault.detail.overview.unnamed');
  if (block.reason === 'OVER_CAP') {
    return t('gerovault.release.overCap', { name, after: usdText(block.afterUsd ?? 0), cap: usdText(block.capUsd), room: usdText(block.roomUsd ?? 0) });
  }
  if (block.reason === 'VALUE_UNKNOWN') return t('gerovault.release.valueUnknown', { name, cap: usdText(block.capUsd) });
  if (block.reason === 'RELEASE_CLOSED') return t('gerovault.release.depositsClosed', { name });
  if (block.reason === 'OTHER_ADDRESS') return t('gerovault.sendGuard.otherAddress', { name });
  // A vault not accepted here: the one funding reason a vault paying another vault refuses for.
  if (block.reason === 'CANDIDATE') return t('gerovault.sendGuard.blocked', { name });
  // Not verified, or no manifest: only ever a warning (the wallet's Send), said as one.
  return t(`gerovault.sendGuard.warn.${block.reason}`, { name });
}

/**
 * What a Send screen says about `block` in one line: a warning (`isDepositWarning`) as the warning the
 * note shows, anything else as the refusal (`depositBlockMessage`).
 */
export function depositNoteMessage(block: DepositBlock, t: Translate): string {
  if (!isDepositWarning(block)) return depositBlockMessage(block, t);
  const name = block.vaultName ? displayLabel(block.vaultName) : t('gerovault.detail.overview.unnamed');
  return t(`gerovault.sendGuard.warn.${block.reason}`, { name });
}

/** The release cap's inputs (GV-37): the vault's UTxOs from the chain reader, the price the wallet shows. Loaded when first needed. */
export const walletCapInputs: GerovaultCapInputs = {
  async held(record) {
    const [{ createVaultChainReader }, { vaultBaseAddress }] = await Promise.all([
      import('@/modules/gerovault/chain/vaultChainReader'),
      import('@/modules/gerovault/spend/vaultSpendContext'),
    ]);
    const utxos = await createVaultChainReader(record.network).utxos(vaultBaseAddress(record.network, record.paymentScriptHash, record.stakeScriptHash).bech32);
    const kinds = new Set<string>();
    let lovelace = 0n;
    for (const [, out] of utxos) {
      lovelace += BigInt(out.value.coins);
      for (const id of out.value.assets?.keys() ?? []) kinds.add(String(id));
    }
    return { lovelace, assets: kinds.size };
  },
  adaUsd() {
    const price = (priceStore.adaUsd as { lastPrice?: unknown } | null)?.lastPrice;
    return typeof price === 'number' && Number.isFinite(price) && price > 0 ? price : null;
  },
};

/** The wallet's own vault store, loaded when first needed. */
async function walletVaultStore(): Promise<VaultStore> {
  return (await import('@/db/vaultStore')).vaultStore;
}

export function useDepositGuard(destinations: () => Addresses) {
  // The same injections as the vault screens (`context.ts`), so a test hands in its own.
  const injectedStore = inject(GEROVAULT_STORE, null);
  const wallet = inject(GEROVAULT_WALLET, null) ?? loggedGerovaultWallet;
  const injectedVerifier = inject(GEROVAULT_FUNDING_VERIFIER, null);
  const capInputs = inject(GEROVAULT_CAP_INPUTS, null) ?? walletCapInputs;
  // The release gate, read at each check: a flag flipped while the screen is open counts at once.
  const networkOpen = inject(GEROVAULT_NETWORK_GATE, null) ?? vaultNetworkOpenNow;
  const block = shallowRef<DepositBlock | null>(null);
  /** Warnings the user confirmed for this payment: `walletId|address|reason`. */
  const confirmed = new Set<string>();
  const confirmedKey = (address: string, reason: string) => `${wallet()?.walletId ?? ''}|${address}|${reason}`;
  /** The address each warning answered was raised for, so `confirm` names exactly that one. */
  const warnedAddress = new WeakMap<DepositBlock, string>();
  /** Tokens in the checked send that go to capped vaults: allowed, not counted toward the cap (GV-37). */
  const unpricedAssets = shallowRef(0);
  let generation = 0;
  /** The payment this screen is on: `reset()` starts the next, and nothing asked for an earlier one is shown. */
  let payment = 0;

  /**
   * Whether `addresses` need the store at all, answered at once: false when none is locked by a
   * script (or no Cardano wallet is logged in), so a screen can skip the asynchronous check.
   */
  function mayBlock(addresses: Addresses): boolean {
    const logged = wallet();
    return !!logged && logged.network !== undefined && anyScriptAddress(addresses);
  }

  /**
   * Whether this wallet may pay `addresses`; with `outputs` (a built transaction's), also whether
   * they stay within the release cap of each vault they pay (GV-37). Never throws.
   */
  async function evaluate(addresses: Addresses, outputs?: readonly CapOutput[]): Promise<DepositBlock | null> {
    const asked = payment;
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
      for (const address of addresses) {
        const result = await guard.depositGuard(address, records, logged.network, verifier, networkOpen);
        if (!result.blocked) continue;
        if (isDepositWarning(result)) {
          const at = String(address);
          if (confirmed.has(confirmedKey(at, result.reason))) continue;
          warnedAddress.set(result, at);
        }
        return result;
      }
      if (!outputs) return null;
      const sends = outputs.map(o => ({ address: String(o.address), lovelace: BigInt(o.value.coins), assets: o.value.assets?.size ?? 0 }));
      const capped = await guard.firstCappedDeposit(sends, records, logged.network, r => capInputs.held(r), capInputs.adaUsd());
      if ('reason' in capped) return capped;
      if (asked === payment) unpricedAssets.value = capped.unpricedAssets;
      return null;
    } catch {
      return { blocked: true, reason: 'STORE_UNAVAILABLE' };
    }
  }

  /**
   * A fresh answer for `addresses`, or for the screen's destinations. A refusal is also shown
   * (`block`), so the screen can say why it stopped.
   */
  async function check(addresses: Addresses = destinations(), outputs?: readonly CapOutput[]): Promise<DepositBlock | null> {
    const mine = ++generation;
    const asked = payment;
    const result = await evaluate(addresses, outputs);
    // An answer for an earlier payment (it was asked before `reset()`) is never shown in this one.
    if (asked === payment && (result || mine === generation)) block.value = result;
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

  /**
   * The user read the warning now shown for `vaultId` and sends anyway: that warning, on that
   * address, is not raised again for this payment. Anything else is asked again.
   */
  function confirm(vaultId: string): void {
    const shown = block.value;
    if (!shown || shown.vaultId !== vaultId || !isDepositWarning(shown)) return;
    const at = warnedAddress.get(shown);
    if (at === undefined) return;
    confirmed.add(confirmedKey(at, shown.reason));
    block.value = null;
  }

  /** A new payment starts: every confirmation is dropped, and the last answer with it. */
  function reset(): void {
    confirmed.clear();
    payment++;
    generation++;
    block.value = null;
    unpricedAssets.value = 0;
  }

  return { block, check, mayBlock, unpricedAssets, confirm, reset };
}
