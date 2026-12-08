import { Serialization, type Cardano } from '@cardano-sdk/core';
import { Messaging } from '@/chrome/messaging';
import { passwordCheckFailure } from '@/shared/utils/passwordCheck';
import { MessageTypes } from '@/models/MessageTypes';
import type { Wallet, Key } from '@/models/types';
import { walletStore } from '@/stores/walletStore';
import { networkStore } from '@/stores/networkStore';
import i18n from '@/plugins/i18n';
import { debugLog } from '@/utils/debug';
import { TxIntentMismatchError, canonicalAddress, scriptSpentInputRefs, verifySpendBound, type SpendBound, type TxIntentViolation } from '@/shared/utils/txIntentGuard';
import { verifyOrderRecipients, type OrderBuilder } from '@/shared/utils/orderRecipients';
import { derivedOwnAddresses } from '@/shared/utils/ownAddresses';
import { backendSource, historySource, outputRef, proveOutputs, sameOutput, tokenEntries } from '@/shared/utils/provenInputs';
import { signsOnDevice, useHardwareTxSigner } from '@/shared/composables/useHardwareTxSigner';
import { utxoToCip30Hex } from './utxoToCip30Hex';
import { cosignLentCollateral, lendPoolCollateral } from './swapCollateral';
import { DEFAULT_ORDER_SPEND_BOUND, aggregatorFeeCap } from './orderSpendBound';

/**
 * Native `Signer` for the embedded `<gero-swap>` widget — dispatches signing across
 * all 5 wallet types, mirroring the exact branches in the (now-retired) SwapSheet.vue:
 * password (SwapSheet.vue:1043-1102) and PRF/PassKey (:1117-1160) here, and Ledger,
 * Trezor and Keystone through useHardwareTxSigner.
 *
 * OPAQUE CBOR INVARIANT: `unsignedTxCbor` is exactly what the widget will submit
 * (cbor + witness-set hex, aggregator co-signs). HW branches that need a Cardano.Tx
 * object (Ledger/Keystone) derive it from this SAME cbor for signing purposes only —
 * they never re-encode the tx body that gets submitted.
 */
export interface NativeSwapSignerOptions {
  /** Host prompts for the spending password (password wallets only). */
  getPassword: () => Promise<string>;
  /** Host runs the PassKey/PRF popup and returns the raw private key bytes. */
  getPrfBytes: () => Promise<Uint8Array>;
  /**
   * Whether to use the Bluetooth Ledger transport instead of USB. Mirrors the `isBT`
   * UI toggle every other Ledger-signing flow exposes (SendSheet.vue, CastVoteDialog.vue,
   * etc.) and defaults to USB (false). Return the user's choice, never
   * `loggedWallet.btSupported`: that says the device CAN use Bluetooth, not that it is
   * connected that way. GeroSwapEmbed.vue asks before each Ledger signature.
   */
  getIsBT?: () => boolean;
  /**
   * How much the transaction being signed may take from the wallet (see
   * orderSpendBound.ts). The swap host answers from what the user asked to
   * swap, read when the signature is requested. Without one, only a signature
   * that takes almost nothing passes.
   */
  getSpendBound?: () => SpendBound | null | Promise<SpendBound | null>;
  /**
   * Who builds what this signer signs: the swap aggregator (the `<gero-swap>`
   * widget) or RealFi through Nexus. Decides which order scripts, and whether an
   * aggregator fee output, a transaction may pay (orderRecipients.ts); everything
   * else must pay the wallet.
   */
  orderBuilder: OrderBuilder;
  /**
   * The Ledger connect the host already started on the user's click (ledgerSigningClick.ts),
   * taken once per signature: its outcome, a DeviceConnectError or null, is used instead of
   * connecting again, so a device picker the user closed is not shown a second time. Null,
   * or no option, when the host started none.
   */
  takeDeviceConnect?: () => Promise<Error | null> | null;
}

/** The protocol's transaction size limit, in bytes, until the epoch parameters are loaded. */
const DEFAULT_MAX_TX_SIZE = 16_384;
/** Room the size check leaves for the witnesses still to come: the wallet's and a co-signer's, about 100 bytes each. */
const WITNESS_ROOM_BYTES = 300;

/**
 * The aggregator selects inputs largest first with no cap, so a swap from a wallet spread over
 * small UTxOs can come back larger than any node accepts. Refuse it before it is signed: the
 * swap screen offers to merge the small UTxOs first (see swapMergeNeed.ts).
 */
function assertFitsOneTransaction(unsignedTxCbor: string): void {
  const limit = networkStore.epochParams?.maxTxSize || DEFAULT_MAX_TX_SIZE;
  if (unsignedTxCbor.length / 2 + WITNESS_ROOM_BYTES > limit) {
    throw new TxIntentMismatchError(String(i18n.t('swap.txTooLarge')), ['txTooLarge']);
  }
}

function isPrfWallet(w: Wallet | null | undefined): boolean {
  return w?.encryptionMethod === 'prf' || (!!w?.prfEncryptedPrivateKey && !!w?.webAuthnCredentialId);
}

/** The signer only ever runs for Cardano wallets (the swap widget is Cardano-only). */
function cardanoUtxos(): Cardano.Utxo[] {
  return (walletStore.utxos || []) as Cardano.Utxo[];
}

/**
 * The lovelace of a UTxO that holds no token, or null when it holds one or cannot be read.
 * A page's UTxOs arrive through the store broadcast with tokens as a plain object and
 * coins and quantities as strings (provenInputs `HeldTokens`). The worker stores an
 * ADA-only UTxO with no token map at all (nexusUtxo.ts), so `assets.size` was never the
 * test that decided; tokenEntries reads either shape, so it cannot become one.
 */
function adaOnlyCoins([, txOut]: Cardano.Utxo): bigint | null {
  try {
    if (tokenEntries(txOut?.value?.assets).length > 0) return null;
    return BigInt(txOut?.value?.coins ?? 0n);
  } catch {
    return null;
  }
}

interface SignTxData {
  txCbor: string;
  partialSign: true;
  utxos: Cardano.Utxo[];
  addresses: unknown;
  mergeWitnesses: false;
  password?: string;
  privateKeyBytes?: number[];
}

export function useNativeSwapSigner(opts: NativeSwapSignerOptions) {
  // Ledger, Trezor and Keystone. The host renders KeystoneSignDialog off `keystone`'s refs.
  const hardware = useHardwareTxSigner({ getIsBT: opts.getIsBT });

  async function getAddresses() {
    const keys = walletStore.keys;
    const used = [...(keys?.payment || []), ...(keys?.change || [])].map((k: Key) => k.address);
    return { used, change: walletStore.loggedWallet?.baseAddress };
  }

  async function getUtxos() {
    return cardanoUtxos().map(utxoToCip30Hex);
  }

  // Collateral for a Plutus script spend (order-cancel): the smallest ADA-only wallet UTxO
  // holding at least 5 ADA, else one borrowed from the Nexus pool (the wallet covers its
  // users' collateral, as it does for trusted dApps through CIP-30). Returns CIP-30 hex
  // TransactionUnspentOutput(s), or [] when the pool cannot lend either (the widget then
  // prompts the user to set collateral aside).
  async function getCollateral() {
    const COLLATERAL_MIN = 5_000_000n;
    const own = cardanoUtxos()
      .map((u) => ({ utxo: u, coins: adaOnlyCoins(u) }))
      .filter((c): c is { utxo: Cardano.Utxo; coins: bigint } => c.coins !== null && c.coins >= COLLATERAL_MIN)
      .sort((a, b) => (a.coins < b.coins ? -1 : a.coins > b.coins ? 1 : 0)) // smallest first
      .slice(0, 1)
      .map((c) => utxoToCip30Hex(c.utxo));
    if (own.length) return own;
    try {
      return [await lendPoolCollateral(walletStore.loggedWallet?.network)];
    } catch {
      return [];
    }
  }

  // ── Password / PRF (background SIGN_TX) — SwapSheet.vue:1043-1102 / :1117-1160 ──
  async function signPasswordOrPrf(cbor: string): Promise<string> {
    const w = walletStore.loggedWallet;
    const data: SignTxData = {
      txCbor: cbor,
      partialSign: true,
      utxos: cardanoUtxos(),
      addresses: walletStore.keys,
      mergeWitnesses: false,
    };

    if (isPrfWallet(w)) {
      const pk = await opts.getPrfBytes();
      data.privateKeyBytes = Array.from(pk);
    } else {
      const password = await opts.getPassword();
      const verify = (await Messaging.sendToBackgroundFromOptions({
        method: MessageTypes.VERIFY_SPENDING_PASSWORD,
        data: { password },
      })) as { data?: { success?: boolean } };
      if (!verify?.data?.success) throw new Error(passwordCheckFailure(verify, 'Invalid spending password'));
      data.password = password;
    }

    const res = (await Messaging.sendToBackgroundFromOptions({
      method: MessageTypes.SIGN_TX,
      data,
    })) as { data?: { witnesses?: string; error?: string } };

    if (!res?.data?.witnesses) throw new Error(res?.data?.error || 'Signing failed');
    return res.data.witnesses;
  }

  /**
   * Refuse a transaction that takes more from the wallet than `bound` allows, or
   * that pays anyone but the wallet, a recognised order for the wallet, or the
   * aggregator's capped fee (verifyOrderRecipients). The aggregator and Nexus build
   * these orders; the wallet decides what it signs.
   *
   * Nothing here takes gero-sync's word, since it is the same backend trust domain
   * as the builder. Own addresses are the ones the wallet derives itself, and the
   * value of every input the budget counts, and of every collateral, is proven from
   * the CBOR of the transaction that created it (provenInputs.ts). An input that
   * cannot be proven, or that the UTxO list describes differently, refuses the order.
   */
  async function assertWithinBound(unsignedTxCbor: string, bound: SpendBound): Promise<void> {
    let violations: TxIntentViolation[] | null;
    try {
      const tx = Serialization.Transaction.fromCbor(unsignedTxCbor as never).toCore();
      const ownAddresses = derivedOwnAddresses(walletStore.keys, walletStore.loggedWallet?.baseAddress);
      // Who receives the outputs does not depend on the inputs, so it is checked whatever the proof says.
      const recipients = verifyOrderRecipients(tx, {
        builder: opts.orderBuilder,
        network: walletStore.loggedWallet?.network,
        ownAddresses,
        maxFeeLovelace: opts.orderBuilder === 'swapAggregator' ? aggregatorFeeCap(bound) : undefined,
      });
      const scriptSpent = scriptSpentInputRefs(tx);
      const refs = [
        ...(tx.body.inputs ?? []).map(outputRef).filter((ref) => !scriptSpent.has(ref)),
        ...(tx.body.collaterals ?? []).map(outputRef),
      ];
      const { proven, unproven } = await proveOutputs(refs, [
        historySource(walletStore.transactions as unknown[]),
        backendSource(walletStore.loggedWallet?.network),
      ]);
      const collateral = walletStore.collateral as Cardano.Utxo | null | undefined;
      const claimed = [...cardanoUtxos(), ...(collateral ? [collateral] : [])];
      const misreported = claimed.some(([txIn, txOut]) => {
        const actual = proven.get(outputRef(txIn));
        return !!actual && !sameOutput(txOut, actual);
      });
      let spend: TxIntentViolation[];
      if (unproven.length > 0 || misreported) {
        debugLog('Native signer: could not prove the inputs of the order', { unproven: unproven.length, misreported });
        spend = [unproven.length > 0 ? 'unprovenInput' : 'misreportedInput'];
      } else {
        const own = new Set(ownAddresses.map(canonicalAddress));
        const ownUtxos: Cardano.Utxo[] = [];
        for (const [ref, txOut] of proven) {
          if (!own.has(canonicalAddress(String(txOut.address)))) continue;
          const [txId, index] = ref.split('#');
          ownUtxos.push([{ txId: txId as Cardano.TransactionId, index: Number(index), address: txOut.address }, txOut]);
        }
        spend = verifySpendBound(tx, { ownAddresses, ownUtxos }, bound);
      }
      violations = [...new Set([...spend, ...recipients])];
    } catch (e) {
      debugLog('Native signer: could not verify the order', e);
      violations = null;
    }
    if (!violations || violations.length > 0) {
      if (violations) debugLog('Native signer: refused an order', violations);
      throw new TxIntentMismatchError(String(i18n.t('txGuard.orderMismatch')), violations ?? []);
    }
  }

  async function signTx(unsignedTxCbor: string, bound?: SpendBound): Promise<string> {
    assertFitsOneTransaction(unsignedTxCbor);
    // A Ledger is reached while the order is checked, not after: the check proves the inputs
    // over the network, and by then Chrome would no longer show its device picker. The connect
    // starts first and is awaited after the check, so a refused order is reported as refused
    // even when the Ledger could not be reached. Opening the device signs nothing.
    const clicked = opts.takeDeviceConnect?.() ?? null;
    const viaBluetooth = clicked === null && (opts.getIsBT?.() ?? false);
    let opened: Awaited<ReturnType<typeof hardware.connect>> = null;
    const connecting: Promise<Error | null> = clicked
      ?? hardware.connect().then(
        (transport) => { opened = transport; return null; },
        (e: unknown) => (e instanceof Error ? e : new Error(String(e))),
      );
    try {
      await assertWithinBound(unsignedTxCbor, bound ?? (await opts.getSpendBound?.()) ?? DEFAULT_ORDER_SPEND_BOUND);
    } catch (e) {
      if (viaBluetooth) {
        // A Bluetooth connect can take up to 12 s to give up on a Ledger that is off: report
        // the refusal now and free the Ledger once the connect settles: only the connection
        // this attempt opened, never one a retry has opened since.
        void connecting.then((failed) => (failed ? undefined : hardware.release(opened)));
      } else {
        // Settle the connect first (a USB device picker may still be open), so a host that
        // frees the Ledger on a refusal frees the one the user picks too.
        await connecting;
      }
      throw e;
    }
    const unreachable = await connecting;
    if (unreachable) throw unreachable;
    // Hardware wallets sign in the page, so a collateral input borrowed from the Nexus pool
    // gets its co-signature here; password and PRF wallets get it in the worker's SIGN_TX.
    if (signsOnDevice(walletStore.loggedWallet?.type)) {
      return cosignLentCollateral(unsignedTxCbor, await hardware.sign(unsignedTxCbor), walletStore.loggedWallet?.network);
    }
    return signPasswordOrPrf(unsignedTxCbor); // Normal (password) + PRF flag on Normal
  }

  const signer = { getAddresses, getUtxos, getCollateral, signTx, meta: { name: 'Gero' } };

  return { signer, keystone: hardware.keystone };
}
