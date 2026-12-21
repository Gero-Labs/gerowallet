import { describe, expect, it, vi } from 'vitest';
import * as bitcoin from 'bitcoinjs-lib';

// bitcoinjs-lib is externalized to Node by Vitest and checks Buffers against Node's Buffer, while
// the sources get the polyfill: hand the sources Node's Buffer too (the bundles use one Buffer).
vi.mock('vite-plugin-node-polyfills/shims/buffer', async () => {
  const { createRequire } = await import('node:module');
  const { Buffer } = createRequire(import.meta.url)('node:buffer');
  return { default: Buffer, Buffer };
});
import { checkProposal, checkSignedProposal, PayjoinCheckError, type PayjoinCheckContext } from './payjoinChecks';

// BIP-78 "Test vectors": P2SH-P2WPKH, 2 sat/vB, maxadditionalfeecontribution 182, fee output 0.
const SIGNED_UNFINALIZED = 'cHNidP8BAHMCAAAAAY8nutGgJdyYGXWiBEb45Hoe9lWGbkxh/6bNiOJdCDuDAAAAAAD+////AtyVuAUAAAAAF6kUHehJ8GnSdBUOOv6ujXLrWmsJRDCHgIQeAAAAAAAXqRR3QJbbz0hnQ8IvQ0fptGn+votneofTAAAAAAEBIKgb1wUAAAAAF6kU3k4ekGHKWRNbA1rV5tR5kEVDVNCHAQQWABTHikVyU1WCjVZYB03VJg1fy2mFMCICAxWawBqg1YdUxLTYt9NJ7R7fzws2K09rVRBnI6KFj4UWRzBEAiB8Q+A6dep+Rz92vhy26lT0AjZn4PRLi8Bf9qoB/CMk0wIgP/Rj2PWZ3gEjUkTlhDRNAQ0gXwTO7t9n+V14pZ6oljUBIgYDFZrAGqDVh1TEtNi300ntHt/PCzYrT2tVEGcjooWPhRYYSFzWUDEAAIABAACAAAAAgAEAAAAAAAAAAAEAFgAURvYaK7pzgo7lhbSl/DeUan2MxRQiAgLKC8FYHmmul/HrXLUcMDCjfuRg/dhEkG8CO26cEC6vfBhIXNZQMQAAgAEAAIAAAACAAQAAAAEAAAAAAA==';
const ORIGINAL = 'cHNidP8BAHMCAAAAAY8nutGgJdyYGXWiBEb45Hoe9lWGbkxh/6bNiOJdCDuDAAAAAAD+////AtyVuAUAAAAAF6kUHehJ8GnSdBUOOv6ujXLrWmsJRDCHgIQeAAAAAAAXqRR3QJbbz0hnQ8IvQ0fptGn+votneofTAAAAAAEBIKgb1wUAAAAAF6kU3k4ekGHKWRNbA1rV5tR5kEVDVNCHAQcXFgAUx4pFclNVgo1WWAdN1SYNX8tphTABCGsCRzBEAiB8Q+A6dep+Rz92vhy26lT0AjZn4PRLi8Bf9qoB/CMk0wIgP/Rj2PWZ3gEjUkTlhDRNAQ0gXwTO7t9n+V14pZ6oljUBIQMVmsAaoNWHVMS02LfTSe0e388LNitPa1UQZyOihY+FFgABABYAFEb2Giu6c4KO5YW0pfw3lGp9jMUUAAA=';
const PROPOSAL = 'cHNidP8BAJwCAAAAAo8nutGgJdyYGXWiBEb45Hoe9lWGbkxh/6bNiOJdCDuDAAAAAAD+////jye60aAl3JgZdaIERvjkeh72VYZuTGH/ps2I4l0IO4MBAAAAAP7///8CJpW4BQAAAAAXqRQd6EnwadJ0FQ46/q6NcutaawlEMIcACT0AAAAAABepFHdAltvPSGdDwi9DR+m0af6+i2d6h9MAAAAAAQEgqBvXBQAAAAAXqRTeTh6QYcpZE1sDWtXm1HmQRUNU0IcAAQEggIQeAAAAAAAXqRTI8sv5ymFHLIjkZNRrNXSEXZHY1YcBBxcWABRfgGZV5ZJMkgTC1RvlOU9L+e2iEAEIawJHMEQCIGe7e0DfJaVPRYEKWxddL2Pr0G37BoKz0lyNa02O2/tWAiB7ZVgBoF4s8MHocYWWmo4Q1cyV2wl7MX0azlqa8NBENAEhAmXWPPW0G3yE3HajBOb7gO7iKzHSmZ0o0w0iONowcV+tAAAA';

const network = bitcoin.networks.testnet;
const unsigned = bitcoin.Psbt.fromBase64(SIGNED_UNFINALIZED, { network });
const originalTx = bitcoin.Psbt.fromBase64(ORIGINAL, { network }).extractTransaction(true);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const SENDER_SCRIPTS = new Set([
  hex(unsigned.data.inputs[0].witnessUtxo!.script),
  hex(unsigned.txOutputs[0].script),
]);

function context(overrides: Partial<PayjoinCheckContext> = {}): PayjoinCheckContext {
  return {
    original: unsigned,
    payeeScript: unsigned.txOutputs[1].script,
    feeContribution: { vout: 0, maxAmount: 182n },
    originalVsize: originalTx.virtualSize(),
    isOwnScript: (script) => SENDER_SCRIPTS.has(hex(script)),
    network,
    ...overrides,
  };
}

type PsbtInput = bitcoin.Psbt['data']['inputs'][number];
type PsbtOutput = bitcoin.Psbt['data']['outputs'][number];
interface InputSpec { hash: Buffer; index: number; sequence: number; data: PsbtInput }
interface OutputSpec { script: Buffer; value: number; data: PsbtOutput }

/** The proposal taken apart, changed, and put together again. */
function proposalWith(change: (parts: { version: number; locktime: number; inputs: InputSpec[]; outputs: OutputSpec[] }) => void): bitcoin.Psbt {
  const p = bitcoin.Psbt.fromBase64(PROPOSAL, { network });
  const parts = {
    version: p.version,
    locktime: p.locktime,
    inputs: p.txInputs.map((txIn, i) => ({
      hash: Buffer.from(txIn.hash), index: txIn.index, sequence: txIn.sequence!, data: { ...p.data.inputs[i] },
    })),
    outputs: p.txOutputs.map((o, j) => ({ script: Buffer.from(o.script), value: o.value, data: { ...p.data.outputs[j] } })),
  };
  change(parts);
  const out = new bitcoin.Psbt({ network });
  out.setVersion(parts.version);
  out.setLocktime(parts.locktime);
  // Every input and output first: bitcoinjs refuses to change a transaction that holds signatures
  parts.inputs.forEach((input) => out.addInput({ hash: input.hash, index: input.index, sequence: input.sequence }));
  parts.outputs.forEach((output) => out.addOutput({ script: output.script, value: output.value }));
  parts.inputs.forEach((input, i) => {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- unknownKeyVals is not an updatable field
    const { unknownKeyVals: _unknown, ...data } = input.data;
    if (Object.keys(data).length) out.updateInput(i, data);
  });
  parts.outputs.forEach((output, j) => {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- unknownKeyVals is not an updatable field
    const { unknownKeyVals: _unknown, ...data } = output.data;
    if (Object.keys(data).length) out.updateOutput(j, data);
  });
  return out;
}

function refusal(ctx: PayjoinCheckContext, proposal: bitcoin.Psbt): string | null {
  try {
    checkProposal(ctx, proposal);
    return null;
  } catch (error) {
    if (error instanceof PayjoinCheckError) return error.code;
    throw error;
  }
}

const P2WPKH = Buffer.from('0014' + '11'.repeat(20), 'hex');

describe('checkProposal: the BIP-78 test vector', () => {
  it('accepts the proposal and rebuilds it with the sender\'s own input data', () => {
    const checked = checkProposal(context(), bitcoin.Psbt.fromBase64(PROPOSAL, { network }));
    expect(checked.senderInputs).toEqual([0]);
    expect(checked.receiverInputs).toBe(1);
    expect(checked.contribution).toBe(182n);
    expect(checked.originalFee).toBe(332n);
    expect(checked.proposalFee).toBe(514n);
    const sender = checked.psbt.data.inputs[0];
    expect(sender.redeemScript).toEqual(unsigned.data.inputs[0].redeemScript);
    expect(sender.bip32Derivation).toEqual(unsigned.data.inputs[0].bip32Derivation);
    expect(sender.partialSig).toBeUndefined();
    const receiver = checked.psbt.data.inputs[1];
    expect(receiver.finalScriptSig).toBeDefined();
    expect(receiver.finalScriptWitness).toBeDefined();
    expect(receiver.bip32Derivation).toBeUndefined();
    expect(checked.psbt.txOutputs.map((o) => o.value)).toEqual(bitcoin.Psbt.fromBase64(PROPOSAL, { network }).txOutputs.map((o) => o.value));
  });

  it('accepts the receiver\'s input placed before the sender\'s', () => {
    const swapped = proposalWith((p) => p.inputs.reverse());
    const checked = checkProposal(context(), swapped);
    expect(checked.senderInputs).toEqual([1]);
  });
});

describe('checkProposal: each violation is refused', () => {
  const cases: [string, PayjoinCheckContext, () => bitcoin.Psbt][] = [
    ['versionChanged', context(), () => proposalWith((p) => { p.version = 1; })],
    ['locktimeChanged', context(), () => proposalWith((p) => { p.locktime = 700_000; })],
    ['inputsMissingOrShuffled', context(), () => proposalWith((p) => { p.inputs.splice(0, 1); })],
    ['keypathsInInput', context(), () => proposalWith((p) => {
      p.inputs[1].data.bip32Derivation = unsigned.data.inputs[0].bip32Derivation;
    })],
    ['partialSigs', context(), () => proposalWith((p) => { p.inputs[0].data.partialSig = unsigned.data.inputs[0].partialSig; })],
    ['senderSequenceChanged', context(), () => proposalWith((p) => { p.inputs[0].sequence = 0xfffffffd; })],
    ['senderInputFinalized', context(), () => proposalWith((p) => {
      p.inputs[0].data.finalScriptSig = p.inputs[1].data.finalScriptSig;
    })],
    ['senderInputUtxoChanged', context(), () => proposalWith((p) => {
      p.inputs[0].data.witnessUtxo = { script: p.inputs[0].data.witnessUtxo!.script, value: 1 };
    })],
    ['senderSighash', context(), () => proposalWith((p) => { p.inputs[0].data.sighashType = 0x83; })],
    ['receiverInputNotFinalized', context(), () => proposalWith((p) => {
      delete p.inputs[1].data.finalScriptSig;
      delete p.inputs[1].data.finalScriptWitness;
    })],
    ['receiverInputMissingUtxo', context(), () => proposalWith((p) => { delete p.inputs[1].data.witnessUtxo; })],
    ['receiverInputInvalidUtxo', context(), () => proposalWith((p) => {
      // A full previous transaction that is not the one the outpoint names
      const other = new bitcoin.Transaction();
      other.addInput(Buffer.alloc(32, 7), 0);
      other.addOutput(P2WPKH, 1000);
      other.addOutput(P2WPKH, 1000);
      p.inputs[1].data.nonWitnessUtxo = other.toBuffer();
    })],
    ['receiverInputIsOurs', context({ isOwnScript: () => true }), () => proposalWith(() => undefined)],
    ['mixedSequence', context(), () => proposalWith((p) => { p.inputs[1].sequence = 0xfffffffd; })],
    ['mixedInputTypes', context(), () => proposalWith((p) => {
      p.inputs[1].data.witnessUtxo = { script: P2WPKH, value: p.inputs[1].data.witnessUtxo!.value };
    })],
    ['keypathsInOutput', context(), () => proposalWith((p) => {
      p.outputs[0].data.bip32Derivation = unsigned.data.outputs[0].bip32Derivation;
    })],
    ['outputsMissingOrShuffled', context(), () => proposalWith((p) => { p.outputs.reverse(); })],
    ['outputsMissingOrShuffled', context(), () => proposalWith((p) => { p.outputs[1].script = P2WPKH; })],
    ['paymentOutputChanged', context(), () => proposalWith((p) => { p.outputs[1].value = 1_999_999; })],
    // A payment to the wallet's own change script: the fee output is never the payment output
    ['paymentOutputChanged', context({ payeeScript: unsigned.txOutputs[0].script }), () => proposalWith(() => undefined)],
    ['outputValueDecreased', context({ feeContribution: undefined }), () => proposalWith(() => undefined)],
    ['feeContributionTooHigh', context(), () => proposalWith((p) => { p.outputs[0].value -= 1; })],
    ['contributionNotForFee', context(), () => proposalWith((p) => {
      p.outputs.push({ script: P2WPKH, value: 100, data: {} });
    })],
    ['absoluteFeeDecreased', context(), () => proposalWith((p) => { p.outputs[1].value += 600; })],
    ['contributionPaysMoreThanInputs', context(), () => proposalWith((p) => {
      // No input added, yet the change pays more fee
      p.inputs.splice(1, 1);
      p.outputs[1].value = 2_000_000;
    })],
  ];

  it.each(cases)('%s', (code, ctx, make) => {
    expect(refusal(ctx, make())).toBe(code);
  });
});

it('a proposal spending one outpoint twice never parses (bitcoinjs refuses it first)', () => {
  const tx = bitcoin.Psbt.fromBase64(PROPOSAL, { network }).txInputs;
  const p = new bitcoin.Psbt({ network });
  p.addInput({ hash: Buffer.from(tx[1].hash), index: tx[1].index });
  expect(() => p.addInput({ hash: Buffer.from(tx[1].hash), index: tx[1].index })).toThrow();
});

describe('checkSignedProposal', () => {
  it('refuses a payjoin below the minimum fee rate', () => {
    const checked = checkProposal(context(), bitcoin.Psbt.fromBase64(PROPOSAL, { network }));
    const tx = originalTx; // any transaction: only its size is read
    expect(() => checkSignedProposal(checked, tx, 2)).not.toThrow();
    expect(() => checkSignedProposal(checked, tx, 4)).toThrow(PayjoinCheckError);
  });
});
