/**
 * What proposals read from the wallet's own stores, and the build they ask of Nexus (worker only).
 * Kept apart from `proposals.ts` so that module stays pure and testable.
 *
 * Nothing about a network is written here: the network id comes from the wallet's network
 * registry (`@/utils/networks`), the validity end from the tip the wallet holds and the clock
 * (`slotAfter`), the least an output may hold from the network's own parameters, and the build is
 * asked for whatever network the open wallet is on.
 */
import { Cardano } from '@cardano-sdk/core';
import { minAdaRequired } from '@cardano-sdk/tx-construction';
import {
  nexusTxApi, requiredAssetsFromOutputs, txOutToNexusOutput, walletUtxosToNexusInputs,
  type BuildTxRequest,
} from '@/api/nexus-tx-api';
import { WalletType } from '@/models/types';
import { withoutPendingSpends } from '@/shared/utils/pendingSpends';
import { slotAfter } from '@/shared/utils/transaction';
import { loadingState } from '@/stores/loading';
import { networkStore } from '@/stores/networkStore';
import { walletStore } from '@/stores/walletStore';
import networks from '@/utils/networks';
import { AGENT_PROPOSAL_VALIDITY_MS } from './config';
import { assetMapOf } from '@/shared/utils/txIntentGuard';
import type { ProposalDeps } from './proposals';
import type { OwnInput } from './proposalVerify';

type StoreDeps = Pick<ProposalDeps, 'funds' | 'minLovelace' | 'validUntil' | 'feeRule' | 'build' | 'confirmed' | 'historyThrough'>;

/** The wallet's outputs a payment may spend: none a pending transaction already spends. */
function spendable(): Cardano.Utxo[] {
  return withoutPendingSpends((walletStore.utxos ?? []) as Cardano.Utxo[], walletStore.transactions);
}

/** What proposals need to know about the open wallet beyond its identity; null with none open. */
export function proposalWalletFacts(): { networkId: number; supported: boolean; syncing: boolean } | null {
  const wallet = walletStore.loggedWallet;
  if (!wallet) return null;
  const networkId = networks.resolveNetworkId(wallet.chain, wallet.network);
  if (typeof networkId !== 'number') return null;
  return {
    networkId,
    // This version approves with the spending password or on the phone, which both need the
    // key the password opens: not a hardware wallet, a PassKey wallet, a Google wallet or a
    // watched one.
    supported: wallet.type === WalletType.Normal && wallet.encryptionMethod !== 'prf' && wallet.encryptionMethod !== 'mpc'
      && !wallet.prfEncryptedPrivateKey,
    syncing: walletStore.isSyncing === true,
  };
}

export function proposalStoreDeps(): StoreDeps {
  return {
    funds() {
      const keys = walletStore.keys;
      if (!keys) return null;
      const ownAddresses = new Set<string>([...(keys.payment ?? []), ...(keys.change ?? [])].map(key => String(key.address)));
      if (ownAddresses.size === 0) return null;
      const ownInputs = new Map<string, OwnInput>();
      let lovelace = 0n;
      for (const [input, output] of spendable()) {
        const address = String(output.address);
        if (!ownAddresses.has(address)) continue;
        const coins = BigInt(output.value.coins);
        // The value comes from the wallet's own synced set, never from what a builder returned.
        ownInputs.set(`${String(input.txId).toLowerCase()}#${input.index}`, {
          address, coins, assets: assetMapOf(output.value),
        });
        lovelace += coins;
      }
      return { ownAddresses, ownInputs, lovelace };
    },

    minLovelace(to) {
      const perByte = networkStore.epochParams?.coinsPerUtxoByte;
      if (perByte === undefined || perByte === null || BigInt(perByte) <= 0n) return null;
      try {
        return minAdaRequired({ address: Cardano.PaymentAddress(to), value: { coins: 0n } }, BigInt(perByte));
      } catch {
        return null;
      }
    },

    validUntil() {
      const tip = networkStore.tip as { slot?: unknown; time?: unknown } | null;
      if (!tip || !Number.isFinite(Number(tip.slot))) return null;
      return slotAfter(tip as Parameters<typeof slotAfter>[0], AGENT_PROPOSAL_VALIDITY_MS);
    },

    feeRule() {
      const params = networkStore.epochParams as { minFeeCoefficient?: unknown; minFeeConstant?: unknown } | null;
      const perByte = Number(params?.minFeeCoefficient);
      const constant = Number(params?.minFeeConstant);
      if (!Number.isSafeInteger(perByte) || !Number.isSafeInteger(constant) || perByte <= 0 || constant < 0) return null;
      return { perByte: BigInt(perByte), constant: BigInt(constant) };
    },

    async build(to, lovelace, validUntilSlot, signal) {
      const wallet = walletStore.loggedWallet;
      if (!wallet?.baseAddress) throw new Error('No wallet to build for');
      const outputs = [txOutToNexusOutput({ address: Cardano.PaymentAddress(to), value: { coins: lovelace } })];
      // The same request Send makes (SendSheet.vue), with a validity end and no message.
      const request: BuildTxRequest = {
        outputs,
        changeAddress: wallet.baseAddress,
        ttl: validUntilSlot,
        utxos: walletUtxosToNexusInputs(spendable(), walletStore.collateral, true, { requiredAssets: requiredAssetsFromOutputs(outputs) }),
      };
      let built: Awaited<ReturnType<typeof nexusTxApi.buildTransferTx>>;
      try {
        // The client refuses a result that differs from the request; `proposals.ts` checks again.
        built = await nexusTxApi.buildTransferTx(request, wallet.network, { signal });
      } catch (error) {
        if (String((error as Error | null)?.message ?? error).includes('Insufficient input')) {
          throw Object.assign(new Error('Insufficient funds'), { code: 'INSUFFICIENT_FUNDS' });
        }
        throw error;
      }
      if (!built?.tx_cbor) throw new Error('Nexus returned no transaction');
      return built.tx_cbor;
    },

    confirmed(txId) {
      return (walletStore.transactions ?? []).some(tx => tx?.tx_hash === txId && !tx.pending && Number(tx.block_height) > 0);
    },

    // The tip the worker holds is the block this wallet's sync last applied, with its
    // transactions (`sync.service.ts` `setSync`), or its stored checkpoint after a login: the
    // history is complete through it, and says nothing about any later slot. Not while the
    // answer to a SUBSCRIBE is still out (`syncPending`): gero-sync sends newer blocks and the
    // batches of a reconnect gap ahead of it, each applied as it comes, so the tip can be ahead
    // of the gap's transactions. Nor while stored rows are still on their way into the list
    // `confirmed` reads (`loadingTxs`). Left open: an answer that never comes is given up on
    // after five minutes (`SYNC_PENDING_MAX_MS`), and the flag then drops without it.
    historyThrough() {
      if (loadingState.syncPending || loadingState.loadingTxs) return null;
      const slot = (networkStore.tip as { slot?: unknown } | null)?.slot;
      return typeof slot === 'number' && Number.isFinite(slot) ? slot : null;
    },
  };
}
