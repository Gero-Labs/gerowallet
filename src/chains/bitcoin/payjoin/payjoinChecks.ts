/**
 * BIP-78 "Sender's payjoin proposal checklist", in full, for v1 and v2 alike (BIP-77 uses the
 * same list). Pure and fail-closed: any doubt is a refusal, and the caller then broadcasts the
 * Original transaction instead.
 *
 * The wallet always asks for `disableoutputsubstitution=true`, so the payment output must keep its
 * script and may only grow. The fee output (the sender's change) may shrink by at most the
 * contribution the sender offered, and only to pay for the receiver's added inputs.
 *
 * On success the proposal is rebuilt from scratch: the sender's inputs carry the Original's own
 * UTXO and key-path data (never the receiver's copy), the receiver's inputs only their UTXO and
 * final scripts, so nothing the receiver added beyond that is ever signed over.
 */
import * as bitcoin from 'bitcoinjs-lib';

export type PayjoinCheckCode =
  | 'versionChanged'
  | 'locktimeChanged'
  | 'inputsMissingOrShuffled'
  | 'duplicateInput'
  | 'keypathsInInput'
  | 'partialSigs'
  | 'senderSequenceChanged'
  | 'senderInputFinalized'
  | 'senderInputUtxoChanged'
  | 'senderSighash'
  | 'receiverInputNotFinalized'
  | 'receiverInputMissingUtxo'
  | 'receiverInputInvalidUtxo'
  | 'receiverInputIsOurs'
  | 'mixedSequence'
  | 'mixedInputTypes'
  | 'keypathsInOutput'
  | 'outputsMissingOrShuffled'
  | 'paymentOutputChanged'
  | 'outputValueDecreased'
  | 'feeContributionTooHigh'
  | 'absoluteFeeDecreased'
  | 'contributionNotForFee'
  | 'contributionPaysMoreThanInputs'
  | 'feeRateBelowMinimum'
  | 'feeTooHigh';

export class PayjoinCheckError extends Error {
  constructor(readonly code: PayjoinCheckCode) {
    super(`Payjoin proposal refused: ${code}`);
    this.name = 'PayjoinCheckError';
  }
}

function refuse(code: PayjoinCheckCode): never {
  throw new PayjoinCheckError(code);
}

export interface FeeContribution {
  /** Most satoshis the fee output may lose */
  readonly maxAmount: bigint;
  /** Index of the fee output in the Original */
  readonly vout: number;
}

export interface PayjoinCheckContext {
  /** The Original PSBT as the wallet built it, with UTXO and key-path data (unsigned or signed) */
  readonly original: bitcoin.Psbt;
  /** The payment output's script */
  readonly payeeScript: Uint8Array;
  readonly feeContribution?: FeeContribution;
  /** The Original's virtual size once signed */
  readonly originalVsize: number;
  /** True for any script the wallet can spend */
  readonly isOwnScript: (script: Uint8Array) => boolean;
  readonly network: bitcoin.Network;
}

export interface CheckedProposal {
  /** The rebuilt proposal, ready for the sender to sign its inputs */
  readonly psbt: bitcoin.Psbt;
  /** Indices (in the proposal) of the sender's inputs: sign these and nothing else */
  readonly senderInputs: readonly number[];
  /** How many inputs the receiver added */
  readonly receiverInputs: number;
  /** What the fee output lost */
  readonly contribution: bigint;
  readonly originalFee: bigint;
  readonly proposalFee: bigint;
}

const outpointKey = (hash: Uint8Array, index: number) => `${Buffer.from(hash).toString('hex')}:${index}`;
const sameBytes = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(Buffer.from(b));

type ScriptKind = 'p2pkh' | 'p2sh' | 'p2wpkh' | 'p2wsh' | 'p2tr' | 'other';

export function scriptKind(script: Uint8Array): ScriptKind {
  const s = script;
  if (s.length === 25 && s[0] === 0x76 && s[1] === 0xa9 && s[2] === 0x14 && s[23] === 0x88 && s[24] === 0xac) return 'p2pkh';
  if (s.length === 23 && s[0] === 0xa9 && s[1] === 0x14 && s[22] === 0x87) return 'p2sh';
  if (s.length === 22 && s[0] === 0x00 && s[1] === 0x14) return 'p2wpkh';
  if (s.length === 34 && s[0] === 0x00 && s[1] === 0x20) return 'p2wsh';
  if (s.length === 34 && s[0] === 0x51 && s[1] === 0x20) return 'p2tr';
  return 'other';
}

/**
 * Expected virtual size of one input of the sender's type (BIP-78 "vsize(sender_input_type)").
 * p2sh is taken as P2SH-P2WPKH, the only wrapped type a wallet like this one spends.
 */
export function inputVsize(kind: ScriptKind): number | null {
  switch (kind) {
    case 'p2wpkh': return 68;
    case 'p2tr': return 58;
    case 'p2sh': return 91;
    case 'p2pkh': return 148;
    default: return null;
  }
}

type PsbtInput = bitcoin.Psbt['data']['inputs'][number];

/** The output an input spends, from its UTXO data; checks the two forms agree with the outpoint. */
function prevOut(input: PsbtInput, hash: Uint8Array, index: number): { script: Uint8Array; value: bigint } | null {
  let fromFull: { script: Uint8Array; value: bigint } | null = null;
  if (input.nonWitnessUtxo) {
    const tx = bitcoin.Transaction.fromBuffer(input.nonWitnessUtxo);
    if (!sameBytes(tx.getHash(), hash)) return null;
    const out = tx.outs[index];
    if (!out) return null;
    fromFull = { script: out.script, value: BigInt(out.value) };
  }
  if (input.witnessUtxo) {
    const fromWitness = { script: input.witnessUtxo.script, value: BigInt(input.witnessUtxo.value) };
    if (fromFull && (fromFull.value !== fromWitness.value || !sameBytes(fromFull.script, fromWitness.script))) return null;
    return fromWitness;
  }
  return fromFull;
}

function hasKeyPaths(input: PsbtInput): boolean {
  return !!(input.bip32Derivation?.length || input.tapBip32Derivation?.length);
}

function isFinalized(input: PsbtInput): boolean {
  return !!(input.finalScriptSig?.length || input.finalScriptWitness?.length);
}

/** Sum of the inputs' values, every input's UTXO data required. */
function inputTotal(psbt: bitcoin.Psbt): bigint {
  let total = 0n;
  psbt.txInputs.forEach((txIn, i) => {
    const prev = prevOut(psbt.data.inputs[i], txIn.hash, txIn.index);
    if (!prev) refuse('receiverInputMissingUtxo');
    total += prev.value;
  });
  return total;
}

const outputTotal = (psbt: bitcoin.Psbt) => psbt.txOutputs.reduce((sum, o) => sum + BigInt(o.value), 0n);

/** The proposal's absolute fee. */
export function psbtFee(psbt: bitcoin.Psbt): bigint {
  return inputTotal(psbt) - outputTotal(psbt);
}

/** Checks a receiver's proposal against the Original. Throws `PayjoinCheckError`. */
export function checkProposal(ctx: PayjoinCheckContext, proposal: bitcoin.Psbt): CheckedProposal {
  const original = ctx.original;
  // OX Agent: [javascript-authorization-security] a receiver's proposal is untrusted: every BIP-78 sender check, fail closed
  if (proposal.version !== original.version) refuse('versionChanged');
  if (proposal.locktime !== original.locktime) refuse('locktimeChanged');

  const origInputs = original.txInputs;
  const propInputs = proposal.txInputs;
  if (origInputs.length === 0) refuse('inputsMissingOrShuffled');
  const sequence = origInputs[0].sequence;
  const firstPrev = prevOut(original.data.inputs[0], origInputs[0].hash, origInputs[0].index);
  const senderKind = scriptKind(firstPrev?.script ?? new Uint8Array(0));

  // ── Inputs ──
  const seen = new Set<string>();
  const senderInputs: number[] = [];
  let next = 0; // next Original input expected, in order
  propInputs.forEach((txIn, i) => {
    const key = outpointKey(txIn.hash, txIn.index);
    if (seen.has(key)) refuse('duplicateInput');
    seen.add(key);
    const input = proposal.data.inputs[i];
    if (hasKeyPaths(input)) refuse('keypathsInInput');
    if (input.partialSig?.length || input.tapKeySig || input.tapScriptSig?.length) refuse('partialSigs');
    const expected = origInputs[next];
    if (expected && outpointKey(expected.hash, expected.index) === key) {
      // the sender's input
      if (txIn.sequence !== expected.sequence) refuse('senderSequenceChanged');
      if (isFinalized(input)) refuse('senderInputFinalized');
      if (input.sighashType !== undefined && input.sighashType !== bitcoin.Transaction.SIGHASH_ALL
        && input.sighashType !== bitcoin.Transaction.SIGHASH_DEFAULT) refuse('senderSighash');
      const ours = original.data.inputs[next].witnessUtxo;
      if (input.witnessUtxo && (!ours || BigInt(input.witnessUtxo.value) !== BigInt(ours.value)
        || !sameBytes(input.witnessUtxo.script, ours.script))) refuse('senderInputUtxoChanged');
      senderInputs.push(i);
      next += 1;
      return;
    }
    // the receiver's input
    if (!isFinalized(input)) refuse('receiverInputNotFinalized');
    if (!input.witnessUtxo && !input.nonWitnessUtxo) refuse('receiverInputMissingUtxo');
    let prev: ReturnType<typeof prevOut>;
    try {
      prev = prevOut(input, txIn.hash, txIn.index);
    } catch {
      prev = null;
    }
    if (!prev) refuse('receiverInputInvalidUtxo');
    if (ctx.isOwnScript(prev.script)) refuse('receiverInputIsOurs');
    if (origInputs.some((o) => outpointKey(o.hash, o.index) === key)) refuse('inputsMissingOrShuffled');
    if (txIn.sequence !== sequence) refuse('mixedSequence');
    if (scriptKind(prev.script) !== senderKind) refuse('mixedInputTypes');
  });
  if (next !== origInputs.length) refuse('inputsMissingOrShuffled');
  if (propInputs.some((txIn) => txIn.sequence !== sequence)) refuse('mixedSequence');

  // ── Outputs ──
  const origOutputs = original.txOutputs;
  let nextOut = 0;
  let contribution = 0n;
  proposal.txOutputs.forEach((out, j) => {
    const data = proposal.data.outputs[j];
    if (data.bip32Derivation?.length || data.tapBip32Derivation?.length) refuse('keypathsInOutput');
    const expected = origOutputs[nextOut];
    if (!expected) return; // an added output, after the Original's
    const value = BigInt(out.value);
    const expectedValue = BigInt(expected.value);
    const sameScript = sameBytes(out.script, expected.script);
    // The fee output is never the payment output, even when both pay the same script
    const payeeExpected = sameBytes(expected.script, ctx.payeeScript);
    if (ctx.feeContribution && nextOut === ctx.feeContribution.vout && sameScript && !payeeExpected) {
      if (value < expectedValue) {
        contribution = expectedValue - value;
        if (contribution > ctx.feeContribution.maxAmount) refuse('feeContributionTooHigh');
      }
      nextOut += 1;
    } else if (sameScript && payeeExpected) {
      // Output substitution is always disabled: the same script, the same or a larger value.
      // A payment output that is gone or moved is caught below (outputsMissingOrShuffled).
      if (value < expectedValue) refuse('paymentOutputChanged');
      nextOut += 1;
    } else if (sameScript) {
      if (value < expectedValue) refuse('outputValueDecreased');
      nextOut += 1;
    }
    // anything else is an output the receiver added
  });
  if (nextOut !== origOutputs.length) refuse('outputsMissingOrShuffled');

  // ── Rebuild: the sender's inputs from the Original, the receiver's as finalized ──
  const rebuilt = new bitcoin.Psbt({ network: ctx.network });
  rebuilt.setVersion(proposal.version);
  rebuilt.setLocktime(proposal.locktime);
  let senderIndex = 0;
  propInputs.forEach((txIn, i) => {
    const base = { hash: Buffer.from(txIn.hash), index: txIn.index, sequence: txIn.sequence };
    if (senderInputs.includes(i)) {
      const o = original.data.inputs[senderIndex++];
      rebuilt.addInput({
        ...base,
        ...(o.witnessUtxo ? { witnessUtxo: o.witnessUtxo } : {}),
        ...(o.nonWitnessUtxo ? { nonWitnessUtxo: o.nonWitnessUtxo } : {}),
        ...(o.redeemScript ? { redeemScript: o.redeemScript } : {}),
        ...(o.bip32Derivation ? { bip32Derivation: o.bip32Derivation } : {}),
        ...(o.tapInternalKey ? { tapInternalKey: o.tapInternalKey } : {}),
        ...(o.tapBip32Derivation ? { tapBip32Derivation: o.tapBip32Derivation } : {}),
      });
    } else {
      const r = proposal.data.inputs[i];
      rebuilt.addInput({
        ...base,
        ...(r.witnessUtxo ? { witnessUtxo: r.witnessUtxo } : {}),
        ...(r.nonWitnessUtxo ? { nonWitnessUtxo: r.nonWitnessUtxo } : {}),
      });
      rebuilt.updateInput(i, {
        ...(r.finalScriptSig ? { finalScriptSig: r.finalScriptSig } : {}),
        ...(r.finalScriptWitness ? { finalScriptWitness: r.finalScriptWitness } : {}),
      });
    }
  });
  proposal.txOutputs.forEach((out) => rebuilt.addOutput({ script: Buffer.from(out.script), value: out.value }));

  // ── Fees ──
  const originalFee = psbtFee(original);
  const proposalFee = psbtFee(rebuilt);
  if (proposalFee < originalFee) refuse('absoluteFeeDecreased');
  if (contribution > proposalFee - originalFee) refuse('contributionNotForFee');
  const added = propInputs.length - origInputs.length;
  const perInput = inputVsize(senderKind);
  if (contribution > 0n) {
    if (perInput === null || added <= 0) refuse('contributionPaysMoreThanInputs');
    // originalFeeRate * vsize(input) * added, rounded up as the offer was
    const bound = (originalFee * BigInt(perInput) * BigInt(added) + BigInt(ctx.originalVsize) - 1n) / BigInt(ctx.originalVsize);
    if (contribution > bound) refuse('contributionPaysMoreThanInputs');
  }

  return { psbt: rebuilt, senderInputs, receiverInputs: added, contribution, originalFee, proposalFee };
}

/** After the sender signed: the payjoin's fee rate is at least `minFeeRate` sat/vB. */
export function checkSignedProposal(checked: CheckedProposal, signedTx: bitcoin.Transaction, minFeeRate: number): void {
  const vsize = signedTx.virtualSize();
  if (Number(checked.proposalFee) < minFeeRate * vsize) refuse('feeRateBelowMinimum');
}
