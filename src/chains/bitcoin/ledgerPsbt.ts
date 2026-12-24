/**
 * What the Ledger Bitcoin app needs to sign a wallet's PSBT, and how its answer is
 * read back (issue 1324).
 *
 * hw-app-btc's `signPsbtBuffer` signs the inputs the device recognises as the
 * account's own: by their BIP32 derivation, or, for a PSBT that names none (one a
 * dApp built), by looking each input's script up in the wallet's known addresses.
 * It answers with a PSBT v2, which bitcoinjs-lib cannot parse, so the device's
 * signatures are copied back into the PSBT the user approved.
 */

import * as bitcoin from 'bitcoinjs-lib';
import { HDKey } from '@scure/bip32';
import type { AddressFormat } from '@ledgerhq/hw-app-btc/lib/getWalletPublicKey';
import type { KnownAddressDerivationsMap, SignPsbtBufferOptions } from '@ledgerhq/hw-app-btc/lib/signPsbt/types';
import { pathStringToArray } from '@ledgerhq/hw-app-btc/lib/bip32';
import { deserializePsbt } from '@ledgerhq/hw-app-btc/lib/signPsbt/parsePsbt';
import { psbtDerivationDepth } from './bitcoinAddressUse';
import { isTaprootScript } from './bitcoinPsbtBuilder';
import { bitcoinAccountPath, DEFAULT_BITCOIN_GAP_LIMIT, type BitcoinHardwareAccount } from './bitcoinKeyManager';

export { parseBitcoinPsbt } from './bitcoinPsbtBuilder';

/** BIP174 PSBT_IN_PARTIAL_SIG: keyed by the signing public key. */
const PSBT_IN_PARTIAL_SIG = 0x02;

/** The device's name for the wallet's address type. */
export function ledgerAddressFormat(addressType = 'segwit'): AddressFormat {
  switch (addressType) {
    case 'legacy': return 'legacy';
    case 'taproot': return 'bech32m';
    case 'segwit': return 'bech32';
    default: throw new Error(`Unknown address type: ${addressType}`);
  }
}

/** The hash a script names its owner by, as hw-app-btc keys its address lookup. */
function scriptHash(pubkey: Buffer, addressType: string): Buffer {
  switch (addressType) {
    case 'legacy': return bitcoin.payments.p2pkh({ pubkey }).hash!;
    // A Taproot script names its tweaked output key, not a hash.
    case 'taproot': return bitcoin.payments.p2tr({ internalPubkey: pubkey.subarray(1, 33) }).pubkey!;
    case 'segwit': return bitcoin.payments.p2wpkh({ pubkey }).hash!;
    default: throw new Error(`Unknown address type: ${addressType}`);
  }
}

/**
 * The account's receive and change addresses the wallet watches, by the hash their
 * script names, each with its public key and full path.
 */
export function ledgerKnownAddressDerivations(
  account: BitcoinHardwareAccount,
  gapLimit: number = DEFAULT_BITCOIN_GAP_LIMIT,
): KnownAddressDerivationsMap {
  const addressType = account.addressType || 'segwit';
  const accountPath = pathStringToArray(bitcoinAccountPath(account.network, addressType, account.accountIndex));
  const accountNode = HDKey.fromExtendedKey(account.xpub);
  const known: KnownAddressDerivationsMap = new Map();
  for (const chain of [0, 1]) {
    for (let index = 0; index < gapLimit; index++) {
      const child = accountNode.derive(`m/${chain}/${index}`);
      if (!child.publicKey) throw new Error('Failed to derive public key');
      const pubkey = Buffer.from(child.publicKey);
      known.set(scriptHash(pubkey, addressType).toString('hex'), { pubkey, path: [...accountPath, chain, index] });
    }
  }
  return known;
}

/**
 * The `signPsbtBuffer` options for the account: sign, never finalize. The known addresses reach
 * the coins and the change of `psbt`, so the device takes neither for someone else's.
 */
export function ledgerSignPsbtOptions(account: BitcoinHardwareAccount, psbt?: bitcoin.Psbt): SignPsbtBufferOptions {
  const addressType = account.addressType || 'segwit';
  return {
    finalizePsbt: false,
    accountPath: bitcoinAccountPath(account.network, addressType, account.accountIndex),
    addressFormat: ledgerAddressFormat(addressType),
    knownAddressDerivations: ledgerKnownAddressDerivations(account, psbt ? psbtDerivationDepth(psbt, account.depth) : account.depth),
  };
}

/**
 * A copy of `psbt` for the device whose outputs name no key path. hw-app-btc looks at inputs and
 * outputs at once and asks the device about every path whose master fingerprint is not its own (a
 * Ledger wallet stores none), and the device refuses a second question while one is open. It finds
 * the change by its script instead, in the known addresses `ledgerSignPsbtOptions` gives it.
 */
export function withoutOutputPaths(psbt: bitcoin.Psbt): bitcoin.Psbt {
  const copy = psbt.clone();
  for (const output of copy.data.outputs) {
    delete output.bip32Derivation;
    delete output.tapBip32Derivation;
    delete output.tapInternalKey;
  }
  return copy;
}

/** How many previous transactions are read at once: explorers slow down a burst. */
const PREVIOUS_READS = 4;

/**
 * A copy of `psbt` that carries the whole transaction each coin comes from. A SegWit signature does
 * not cover the other inputs' amounts, so without these the device cannot check what it spends and
 * warns "Unverified inputs". A Taproot signature covers every amount and needs none.
 *
 * All or nothing: when one cannot be read the PSBT goes to the device as it is, and the device
 * shows its warning. The approved PSBT itself is never changed.
 */
export async function withPreviousTransactions(
  psbt: bitcoin.Psbt,
  readHex: (txid: string) => Promise<string>,
): Promise<bitcoin.Psbt> {
  const missing = psbt.data.inputs.flatMap((input, i) => (
    input.nonWitnessUtxo || (input.witnessUtxo && isTaprootScript(input.witnessUtxo.script))
      ? [] : [{ i, txid: Buffer.from(psbt.txInputs[i].hash).reverse().toString('hex') }]));
  const txids = [...new Set(missing.map(({ txid }) => txid))];
  const previous = new Map<string, Buffer>();
  try {
    for (let at = 0; at < txids.length; at += PREVIOUS_READS) {
      await Promise.all(txids.slice(at, at + PREVIOUS_READS).map(async (txid) => {
        const tx = bitcoin.Transaction.fromHex(await readHex(txid));
        // OX Agent: [javascript-data-integrity] the explorer's bytes are used only when they hash to the id the coin names
        if (tx.getId() !== txid) throw new Error('Not the transaction asked for');
        previous.set(txid, tx.toBuffer());
      }));
    }
    const full = psbt.clone();
    for (const { i, txid } of missing) full.updateInput(i, { nonWitnessUtxo: previous.get(txid)! });
    return full;
  } catch {
    console.warn('Previous transactions not read: the Ledger cannot check the input amounts and will warn');
    return psbt;
  }
}

/**
 * Copies the signatures in the device's signed PSBT (v0 or v2) into `psbt`, the one
 * the user approved, and returns it. Fails when the device signed nothing.
 */
export function mergeLedgerSignatures(psbt: bitcoin.Psbt, signedPsbt: Buffer): bitcoin.Psbt {
  const signed = deserializePsbt(signedPsbt);
  if (signed.getGlobalInputCount() !== psbt.inputCount) {
    throw new Error('Device response does not match the approved Bitcoin transaction');
  }
  let added = 0;
  psbt.data.inputs.forEach((input, i) => {
    const partialSig = signed.getInputKeyDatas(i, PSBT_IN_PARTIAL_SIG)
      .filter((pubkey) => !input.partialSig?.some((sig) => sig.pubkey.equals(pubkey)))
      .map((pubkey) => ({ pubkey, signature: signed.getInputPartialSig(i, pubkey)! }));
    const tapKeySig = input.tapKeySig ? undefined : signed.getInputTapKeySig(i);
    if (partialSig.length) psbt.updateInput(i, { partialSig });
    if (tapKeySig) psbt.updateInput(i, { tapKeySig });
    added += partialSig.length + (tapKeySig ? 1 : 0);
  });
  if (!added) throw new Error('The Ledger did not sign any input of this transaction');
  return psbt;
}
