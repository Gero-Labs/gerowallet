/**
 * BIP-352 Silent Payments in a PSBT: the placeholder output a send is built with, the swap to the
 * real output once the inputs' private keys are known, and the signer of a found output.
 *
 * A silent payment output depends on the private keys of the inputs, so the coin selection runs on
 * a placeholder output of the same size (a Taproot output to the recipient's spend key) and the
 * signer swaps it for the real one before it signs anything. Only software wallets can do this:
 * no hardware signer Gero supports implements BIP-352.
 */

import * as bitcoin from 'bitcoinjs-lib';
import * as ecc from 'tiny-secp256k1';
import { getBitcoinNetwork } from './bitcoinPsbtBuilder';
import { silentPaymentOutputs, type SilentPaymentInputKey, type SilentPaymentRecipient } from './silentPayments';

/** A Taproot output script (`OP_1 <32 bytes>`) for an x-only key. */
export function taprootScriptOf(xOnly: Uint8Array): Buffer {
  if (xOnly.length !== 32) throw new Error('Taproot key must be 32 bytes');
  return Buffer.concat([Buffer.from([0x51, 0x20]), Buffer.from(xOnly)]);
}

/**
 * The script a send to `recipient` is built with before its inputs are signed: a Taproot output to
 * the spend key, the same 34 bytes the real output has, so the fee does not move when it is
 * swapped. Never broadcast: {@link withSilentPaymentOutputs} refuses to leave one in place.
 */
export function silentPaymentPlaceholderScript(recipient: SilentPaymentRecipient): Buffer {
  return taprootScriptOf(recipient.spend.slice(1));
}

/** The address of {@link silentPaymentPlaceholderScript} on `network`, for the coin selection. */
export function silentPaymentPlaceholderAddress(recipient: SilentPaymentRecipient, network: string): string {
  return bitcoin.address.fromOutputScript(silentPaymentPlaceholderScript(recipient), getBitcoinNetwork(network));
}

/** Display-order txid of a PSBT input. */
function inputTxid(psbt: bitcoin.Psbt, i: number): string {
  return Buffer.from(psbt.txInputs[i].hash).reverse().toString('hex');
}

/**
 * A copy of `psbt` whose placeholder outputs pay the real silent payment outputs. `inputKeys` are
 * the private keys of EVERY input, in input order, with `taproot` set for a Taproot key-path input
 * (whose key here is the one that signs it: BIP-86 tweaked, or a found output's `b + t`).
 *
 * OX Agent: the swap must replace every placeholder exactly once and leave none behind; a
 * placeholder that reached the chain would pay the recipient's spend key directly, which no
 * scanner finds. Anything unexpected throws before a signature exists.
 */
export function withSilentPaymentOutputs(
  psbt: bitcoin.Psbt,
  network: bitcoin.Network,
  recipients: readonly SilentPaymentRecipient[],
  inputKeys: readonly SilentPaymentInputKey[],
): bitcoin.Psbt {
  if (recipients.length === 0) return psbt;
  if (inputKeys.length !== psbt.txInputs.length) throw new Error('Every input must sign a silent payment');
  if (psbt.data.inputs.some((input) => input.partialSig?.length || input.tapKeySig || input.finalScriptWitness || input.finalScriptSig)) {
    throw new Error('A silent payment cannot be added to a signed transaction');
  }
  const outpoints = psbt.txInputs.map((_, i) => ({ txid: inputTxid(psbt, i), vout: psbt.txInputs[i].index }));
  const keys = silentPaymentOutputs(inputKeys, outpoints, recipients);

  const scripts: Buffer[] = psbt.txOutputs.map((o) => Buffer.from(o.script));
  const used = new Set<number>();
  recipients.forEach((recipient, n) => {
    const placeholder = silentPaymentPlaceholderScript(recipient);
    const index = scripts.findIndex((s, j) => !used.has(j) && s.equals(placeholder));
    if (index < 0) throw new Error('The silent payment output is missing');
    used.add(index);
    scripts[index] = taprootScriptOf(keys[n]);
  });
  for (const recipient of recipients) {
    if (scripts.some((s) => s.equals(silentPaymentPlaceholderScript(recipient)))) {
      throw new Error('A silent payment placeholder was left in the transaction');
    }
  }

  const next = new bitcoin.Psbt({ network });
  next.setVersion(psbt.version);
  next.setLocktime(psbt.locktime);
  psbt.txInputs.forEach((txIn, i) => {
    next.addInput({ hash: txIn.hash, index: txIn.index, sequence: txIn.sequence, ...psbt.data.inputs[i] });
  });
  psbt.txOutputs.forEach((txOut, j) => {
    // A swapped output carries no metadata: the placeholder had none, and it is not ours
    const data = used.has(j) ? {} : psbt.data.outputs[j];
    next.addOutput({ ...data, script: scripts[j], value: txOut.value });
  });
  return next;
}

/**
 * Signer for the key-path spend of a found silent payment output, whose private key is
 * `b_spend + t_k` with no BIP-341 tweak (the output key is that key itself). Negated for an odd y,
 * per BIP-340. `publicKey` is the output key, which bitcoinjs matches against the spent script.
 */
export function silentPaymentKeyPathSigner(privateKey: Uint8Array): bitcoin.Signer {
  const point = ecc.pointFromScalar(privateKey, true);
  if (!point) throw new Error('Invalid silent payment key');
  const even = point[0] === 0x03 ? ecc.privateNegate(privateKey) : privateKey;
  const publicKey = Buffer.from(ecc.pointFromScalar(even, true)!);
  return {
    publicKey,
    sign: () => {
      throw new Error('A Taproot input takes a Schnorr signature');
    },
    signSchnorr: (hash: Buffer) => Buffer.from(ecc.signSchnorr(hash, even)),
  };
}

/** The worker's answer to a hardware wallet asked to pay a silent payment address. */
export const SILENT_PAYMENT_HARDWARE_ERROR = 'SILENT_PAYMENT_HARDWARE';
